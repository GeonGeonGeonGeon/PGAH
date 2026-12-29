// md 파일을 읽기만 하는 화면. 왼쪽에 열었던 파일, 가운데 내용, 오른쪽에 목차.
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Outline, useOutlineFromMarkdown } from '@astryxdesign/core/Outline';
import { useActions } from './actions.js';
import { when } from './format.js';
import { Icon } from './icons.jsx';
import { dropMd, loadMdFiles, openPicker, pickMd, removeMd, useMdFiles } from './mdFiles.js';
import { useNarrow } from './narrow.js';
import { Top, copy } from './parts.jsx';
import { Base, Rich } from './Rich.jsx';
import { SidePanel } from './Sidebar.jsx';
import { toast } from './toasts.js';

const restore = () => { if (location.hash !== '#/md') history.replaceState(null, '', '#/md'); };
function Contents({ text, scroll }) {
  const items = useOutlineFromMarkdown(text);
  // 목차를 누르면 주소의 # 뒤가 제목으로 바뀐다. 허브는 그 자리를 화면 주소로 쓰므로 돌려놓는다
  return items.length > 1 ? <div className="toc" onClick={restore} onKeyUp={restore}><b>목차</b><Outline items={items} density="compact" label="목차" scrollContainerRef={scroll} /></div> : <div />;
}

export function MdReader() {
  const { list, picked } = useMdFiles();
  const [over, setOver] = useState(false);
  const scroll = useRef(null);
  const narrow = useNarrow();
  const file = list.find((item) => item.id === picked);
  useEffect(() => { loadMdFiles(); }, []);
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [picked]);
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
          {file && <Button size="sm" label="다시 읽기" onClick={() => pickMd(file.id)} />}
        </Top>
        <div className="body" ref={scroll} data-scroll tabIndex={-1}>
          {file?.problem && <div className="box need" style={{ marginBottom: 16 }}>원본을 읽지 못했습니다: {file.problem}<div className="quiet">{when(file.readAt)} 에 마지막으로 읽은 내용을 보여 줍니다.</div></div>}
          {file ? (
            <Base.Provider value={{ projectId: file.projectId ?? null, dir: file.path?.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '' }}>
              <div className="reader"><article><Rich level={1}>{file.text}</Rich></article><Contents key={file.id} text={file.text} scroll={scroll} /></div>
            </Base.Provider>
          ) : <p className="quiet">{narrow ? '아래의 `목록` 에서 `파일 열기` 를 누르세요.' : '왼쪽에 md 파일을 끌어다 놓거나 `파일 열기` 를 누르세요.'} 답변 속의 md 파일 이름을 눌러도 여기서 열립니다.</p>}
        </div>
      </main>
    </>
  );
}
