// 답변과 md 파일을 그린다. HTML 은 글자로만 보이고, mermaid 는 그림으로, md 파일 이름은 MD 리더로 여는 단추로 바뀐다.
import { createContext, memo, useContext, useEffect, useState } from 'react';
import { Code } from '@astryxdesign/core/Code';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Link } from '@astryxdesign/core/Link';
import { Markdown } from '@astryxdesign/core/Markdown';
import { openServerMd } from './mdFiles.js';

// 이 글이 속한 프로젝트와, 상대 경로의 기준 폴더
export const Base = createContext({ projectId: null, dir: '' });

const MD = /\.(?:md|markdown)$/i;
const MD_IN_TEXT = /(?:[A-Za-z]:[\\/])?[^\s"'`()<>[\]{}|*?:,;]+\.(?:md|markdown)(?![A-Za-z0-9_])/gi;
const isPath = (text) => MD.test(text) && !/[\s*<>|]/.test(text) && !/^https?:/i.test(text);

// 링크 안의 글에 든 md 이름은 단추로 바꾸지 않는다. 바꾸면 한 번 눌러 링크와 단추가 함께 눌린다
const InLink = createContext(false);
function MdLink({ path, relative = false, children }) {
  const { projectId, dir } = useContext(Base);
  if (useContext(InLink)) return children ?? path;
  const target = relative && dir && !/^([A-Za-z]:|[\\/])/.test(path) ? `${dir}/${path}` : path;
  return <button type="button" className="mdlink" title={`MD 리더로 열기: ${target}`} onClick={() => openServerMd(projectId, target)}>{children ?? path}</button>;
}

// 그림은 CSS 변수를 읽지 못해 테마의 어두운 색을 그대로 적는다
const COLORS = { darkMode: true, background: '#1b1b1b', primaryColor: '#253c5a', primaryBorderColor: '#6d9cfe', primaryTextColor: '#ffffff', secondaryColor: '#28413c', tertiaryColor: '#303030', lineColor: '#9e9e9e', textColor: '#ffffff', noteBkgColor: '#453a1c', noteTextColor: '#ffffff', edgeLabelBackground: '#262626', fontFamily: 'inherit', fontSize: '14px' };
let drawing = 0;
function Diagram({ code }) {
  const [drawn, setDrawn] = useState(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const { default: mermaid } = await import('mermaid');
      mermaid.initialize({ startOnLoad: false, theme: 'base', themeVariables: COLORS, securityLevel: 'strict', suppressErrorRendering: true });
      drawing += 1;
      const { svg } = await mermaid.render(`diagram-${drawing}`, code);
      if (live) setDrawn({ svg });
    })().catch((error) => { if (live) setDrawn({ error: error.message }); });
    return () => { live = false; };
  }, [code]);
  if (drawn?.svg) return <div className="diagram" role="img" aria-label="그림" dangerouslySetInnerHTML={{ __html: drawn.svg }} />;
  return <>{drawn?.error && <p className="small">그림으로 그리지 못해 원문을 보입니다: {drawn.error.split('\n')[0]}</p>}<CodeBlock code={code} language="text" /></>;
}

// '%' 가 그냥 글자로 든 주소는 풀 수 없다. 그대로 두지 않으면 화면 전체가 그려지지 않는다
const decoded = (href) => { try { return decodeURI(href); } catch { return href; } };
const components = {
  code: ({ code, language }) => (language === 'mermaid' ? <Diagram code={code} /> : <CodeBlock code={code} language={language ?? 'text'} />),
  inlineCode: ({ children }) => (isPath(children) ? <MdLink path={children}><Code>{children}</Code></MdLink> : <Code>{children}</Code>),
  link: ({ href, children }) => {
    const [path] = decoded(href).split('#');
    const inside = <InLink.Provider value>{children}</InLink.Provider>;
    if (/^(https?|mailto):/i.test(href)) return <Link type="inherit" href={href} isExternalLink target="_blank" rel="noopener noreferrer" hasUnderline>{inside}</Link>;
    return isPath(path) ? <MdLink path={path} relative>{inside}</MdLink> : <span title={path}>{children}</span>;
  },
  // 그림 파일은 서버가 내주지 않는다. 자리만 글로 알린다
  image: ({ src, alt }) => <span className="small">[그림: {alt || src}]</span>,
};
const inlinePlugins = [{ pattern: MD_IN_TEXT, render: (match, key) => <MdLink key={key} path={match[0]} /> }];

export const Rich = memo(({ children, level = 3, width = '100%' }) => (
  <Markdown density="compact" headingLevelStart={level} contentWidth={width} autolink="gfm" components={components} inlinePlugins={inlinePlugins}>{children ?? ''}</Markdown>
));
