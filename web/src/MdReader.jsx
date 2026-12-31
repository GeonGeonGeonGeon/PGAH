// md 파일을 읽기만 하는 화면. 왼쪽에 열었던 파일, 가운데 내용, 오른쪽에 목차(좁은 창에서는 제목 줄 아래에 접어 둔다).
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Link } from '@astryxdesign/core/Link';
import { parseMarkdownAst, visitMarkdownNodes } from '@astryxdesign/core/Markdown';
import { Outline } from '@astryxdesign/core/Outline';
import { useActions } from './actions.js';
import { when } from './format.js';
import { Icon } from './icons.jsx';
import { arrived, dropMd, openMdReader, openPicker, pickMd, removeMd, useMdFiles } from './mdFiles.js';
import { useNarrow } from './narrow.js';
import { Top, copy } from './parts.jsx';
import { Base, InLink, MdLink, Rich, components, decoded, isPath } from './Rich.jsx';
import { SidePanel } from './Sidebar.jsx';
import { toast } from './toasts.js';

// ── 제목 ── 화면 부품이 붙이는 id 는 한글을 버려 서로 겹친다(서버에 설치 → section). GitHub 와 같은 이름을 만들어 바꿔 붙인다
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((tag) => `article ${tag}`).join();
const textOf = (nodes, forSlug) => nodes.map((node) => {
  if (node.type === 'image') return forSlug ? '' : node.alt;
  if (node.children) return textOf(node.children, forSlug);
  return (node.type === 'text' && forSlug ? node.value.replace(/<\/?[a-z][^>]*>/gi, '') : node.value) ?? '';
}).join('');
const plain = (text) => text.normalize('NFC').replace(/\uFE0F/g, '').toLowerCase();
// 문서의 제목을 화면에 그려지는 차례대로. isTop 은 목차에 나오는 것(인용이나 목록 안에 든 제목이 아닌 것)
export function headingsOf(text) {
  const root = parseMarkdownAst(text, { autolink: 'gfm' });
  const [found, used] = [[], new Map()];
  visitMarkdownNodes(root, 'heading', (node) => {
    const base = plain(textOf(node.children, true).trim()).replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\- ]/gu, '').replaceAll(' ', '-');
    let slug = base;
    // 같은 이름이 또 나오면 -1, -2 를 붙인다. 붙인 이름을 이미 다른 제목이 쓰면 다음 수로 간다
    while (used.has(slug)) { used.set(base, used.get(base) + 1); slug = `${base}-${used.get(base)}`; }
    used.set(slug, 0);
    found.push({ slug, id: `md-${slug}`, label: textOf(node.children, false).trim(), level: node.depth, isTop: root.children.includes(node) });
  });
  return found;
}
const nameOf = (hash) => { try { return decodeURIComponent(hash); } catch { return hash; } };
export const findHeading = (headings, hash) => { const name = plain(nameOf(hash)); return headings.findIndex((item) => item.slug === name); };

// 주소는 바꾸지 않는다. 허브는 주소의 # 뒤를 화면 주소로 쓴다
export function showHeading(box, at) {
  const heading = box.querySelectorAll(HEADINGS)[at];
  if (!heading) return;
  box.scrollTo({ top: box.scrollTop + heading.getBoundingClientRect().top - box.getBoundingClientRect().top - 12 });
  heading.tabIndex = -1; // Tab 이 그 제목 다음부터 이어지게 한다
  heading.focus({ preventScroll: true });
}

// ── 문서 안의 링크와 그림 ── 대화 답변에는 없는 것이라 여기서만 켠다
export const Doc = createContext({ projectId: null, dir: '', readAt: 0, jump: () => {} });

function DocLink({ href, children }) {
  const { jump } = useContext(Doc);
  const at = href.indexOf('#');
  const inside = <InLink.Provider value>{children}</InLink.Provider>;
  if (at === 0) return <button type="button" className="mdlink" title={`제목으로 가기: ${nameOf(href.slice(1))}`} onClick={() => jump(href.slice(1))}>{inside}</button>;
  const [path] = decoded(href).split('#');
  if (at > 0 && isPath(path)) return <MdLink path={path} relative heading={href.slice(at + 1)}>{inside}</MdLink>;
  return <components.link href={href}>{children}</components.link>;
}

// 그림을 부를 주소({ url })나 부르지 않는 까닭({ why }). 프로젝트 밖인지는 서버가 실제 경로로 가린다
export function imageOf(src, { projectId, dir, readAt }) {
  if (/^(https?:)?\/\//i.test(src)) return { why: '인터넷 그림은 불러오지 않습니다', open: src.startsWith('//') ? `https:${src}` : src };
  const path = nameOf(src.replace(/[?#].*$/s, '')).replace(/^file:\/\/(?=\/)/i, '').replace(/^\/(?=[a-z]:)/i, '');
  if (/^[a-z][a-z\d+.-]+:/i.test(path)) return { why: '보일 수 없는 주소입니다' };
  if (/^[\\/]{2}/.test(path)) return { why: '등록한 프로젝트 폴더 밖의 그림입니다' };
  if (!projectId) return { why: '어느 프로젝트의 문서인지 알 수 없어 그림 파일을 찾지 못합니다' };
  const full = dir && !/^([a-z]:|[\\/])/i.test(path) ? `${dir}/${path}` : path;
  // 문서를 다시 읽으면 그림도 다시 받게 읽은 때를 붙인다
  return { url: `/api/md/image?project=${projectId}&path=${encodeURIComponent(full)}&at=${readAt}` };
}
// 그림 자리(img)는 실패한 까닭을 알려 주지 않아 같은 주소에 한 번 더 묻는다
export async function whyNot(url) {
  let response;
  try { response = await fetch(url); } catch { return '서버에 닿지 않습니다'; }
  if (response.ok) { response.body?.cancel(); return '그림으로 읽을 수 없는 파일입니다'; }
  return (await response.json().catch(() => ({}))).error ?? `요청이 실패했습니다(${response.status})`;
}
function DocImage({ src, alt }) {
  const { url, why, open } = imageOf(src, useContext(Doc));
  const isInLink = useContext(InLink);
  const [failed, setFailed] = useState(null);
  const reason = why ?? (failed?.url === url ? failed.why : null);
  if (!reason) return <img src={url} alt={alt} title={alt || undefined} onError={() => whyNot(url).then((text) => setFailed({ url, why: text }))} />;
  return <span className="small">[그림: {alt || src}] {reason}{open && !isInLink && <>{' · '}<Link type="inherit" href={open} isExternalLink target="_blank" rel="noopener noreferrer" hasUnderline>새 창에서 열기</Link></>}</span>;
}
export const parts = { ...components, link: DocLink, image: DocImage };

function Article({ text, headings }) {
  const own = useRef(null);
  useLayoutEffect(() => { own.current.parentNode.querySelectorAll(HEADINGS).forEach((element, index) => { if (headings[index]) element.id = headings[index].id; }); }, [headings]);
  return <article ref={own}><Rich level={1} parts={parts}>{text}</Rich></article>;
}

// ── 목차 ──
const restore = () => { if (location.hash !== '#/md') history.replaceState(null, '', '#/md'); };
function Contents({ items, scroll }) {
  // 목차를 누르면 주소의 # 뒤가 제목으로 바뀐다. 허브는 그 자리를 화면 주소로 쓰므로 돌려놓는다. 스페이스는 누르는 순간 초점이 제목으로 옮겨 가 뗄 때는 늦다
  return items.length > 1 ? <div className="toc" onClick={restore} onKeyDown={restore}><b>목차</b><Outline items={items} density="compact" label="목차" scrollContainerRef={scroll} /></div> : <div />;
}
// 좁은 창의 접었다 펴는 목차. 넓은 창에서는 pages.css 가 숨긴다
export function ContentsBar({ headings, onPick, isOpenAtFirst = false }) {
  const [open, setOpen] = useState(isOpenAtFirst);
  const own = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (event) => { if (!own.current?.contains(event.target)) setOpen(false); };
    addEventListener('pointerdown', away);
    return () => removeEventListener('pointerdown', away);
  }, [open]);
  const close = (event) => { if (event.key !== 'Escape' || !open) return; event.preventDefault(); setOpen(false); own.current.querySelector('.fold').focus(); };
  if (headings.filter((item) => item.isTop).length < 2) return null;
  return (
    <div className="toc-bar" ref={own} onKeyDown={close}>
      <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} 목차</button>
      {open && <nav aria-label="목차">{headings.map((item, index) => item.isTop && <button key={item.id} type="button" className="line" style={{ paddingLeft: 8 + 16 * Math.max(0, item.level - 2) }} onClick={() => { setOpen(false); onPick(index); }}><span className="t">{item.label}</span></button>)}</nav>}
    </div>
  );
}

export function MdReader() {
  const { list, picked, wanted } = useMdFiles();
  const [over, setOver] = useState(false);
  const scroll = useRef(null);
  const narrow = useNarrow();
  const file = list.find((item) => item.id === picked);
  const text = file?.text ?? '';
  const headings = useMemo(() => headingsOf(text), [text]);
  const items = useMemo(() => headings.filter((item) => item.isTop), [headings]);
  const jump = (hash) => {
    const at = findHeading(headings, hash);
    if (at >= 0) showHeading(scroll.current, at);
    else if (/^(top)?$/i.test(hash)) scroll.current.scrollTo({ top: 0 });
    else toast({ title: '이 문서에 그 제목이 없습니다', text: nameOf(hash), ms: 4000, key: 'md-heading' });
  };
  const latest = useRef(jump);
  latest.current = jump;
  const dir = file?.path?.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  const [projectId, readAt] = [file?.projectId ?? null, file?.readAt];
  const base = useMemo(() => ({ projectId, dir }), [projectId, dir]);
  const doc = useMemo(() => ({ projectId, dir, readAt, jump: (hash) => latest.current(hash) }), [projectId, dir, readAt]);
  useEffect(() => { openMdReader(); }, []);
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [picked]);
  // 다른 문서의 제목 링크로 열었으면 맨 위로 올린 뒤 그 제목으로 간다
  useEffect(() => { if (wanted && wanted.id === picked) { latest.current(wanted.heading); arrived(); } }, [wanted, picked]);
  useActions({ move: (step) => { const next = list[list.indexOf(file) + step]; if (next) pickMd(next.id); } });
  const drop = {
    onDragOver: (event) => { event.preventDefault(); setOver(true); },
    onDragLeave: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(false); },
    onDrop: (event) => { event.preventDefault(); setOver(false); dropMd(event.dataTransfer); },
  };
  const where = file && [file.project, file.path].filter(Boolean).join(' · ');
  return (
    <>
      <SidePanel label="열었던 md 파일">
        <div className="drop" {...drop}>{!narrow && 'md 파일을 여기에 끌어다 놓기'}<Button size="sm" label="파일 열기" onClick={openPicker} /></div>
        <div className="list">
          {list.length > 0 && <div className="group">열었던 파일</div>}
          {list.map((item) => (
            <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button type="button" className={`line${item.id === picked ? ' on' : ''}`} data-row style={{ minWidth: 0 }} title={item.full ?? item.name} aria-current={item.id === picked || undefined} onClick={() => pickMd(item.id)}><Icon name="doc" size={14} /><span className="t">{item.name}</span><span className="e">{when(item.openedAt)}</span></button>
              <IconButton size="sm" variant="ghost" icon={<Icon name="close" size={13} />} label={`${item.name} 목록에서 빼기`} onClick={() => removeMd(item.id)} />
            </div>
          ))}
          {list.length > 0 && <p className="small pad">× 는 목록에서만 뺍니다. 파일은 그대로 있습니다.</p>}
        </div>
      </SidePanel>
      <main className={`main${over ? ' dropping' : ''}`} {...drop}>
        <Top title={file?.name ?? 'MD 리더'}>
          {file && <span className="where" title={file.full}>{where && `${where} · `}{file.problem ? '원본을 못 읽음' : `원본에서 ${when(file.readAt)} 에 읽음`}</span>}
          {file?.full && <Button size="sm" label="경로 복사" onClick={() => copy(file.full).then(() => toast({ title: '경로를 복사했습니다', ms: 2500, key: 'copied' }))} />}
          {file && !file.problem && <Button size="sm" label="다시 읽기" onClick={() => pickMd(file.id)} />}
        </Top>
        {file && <ContentsBar key={file.id} headings={headings} onPick={(at) => showHeading(scroll.current, at)} />}
        <div className="body" ref={scroll} data-scroll tabIndex={-1}>
          {file?.problem && <div className="box need" style={{ marginBottom: 16 }}>원본을 읽지 못했습니다: {file.problem}<div className="quiet">{when(file.readAt)} 에 마지막으로 읽은 내용을 보여 줍니다.</div><div style={{ marginTop: 8 }}>{file.path || file.handle ? <Button size="sm" label="다시 읽기" onClick={() => pickMd(file.id)} /> : <Button size="sm" label="파일 다시 열기" onClick={openPicker} />}</div></div>}
          {file ? (
            <Base.Provider value={base}>
              <Doc.Provider value={doc}>
                <div className="reader"><Article text={text} headings={headings} /><Contents key={file.id} items={items} scroll={scroll} /></div>
              </Doc.Provider>
            </Base.Provider>
          ) : <p className="quiet">{narrow ? '아래의 `목록` 에서 `파일 열기` 를 누르세요.' : '왼쪽에 md 파일을 끌어다 놓거나 `파일 열기` 를 누르세요.'} 답변 속의 md 파일 이름을 눌러도 여기서 열립니다.</p>}
        </div>
      </main>
    </>
  );
}
