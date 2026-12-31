import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { useActions } from './actions.js';
import { FileLine, changeKey } from './Changes.jsx';
import { CloudFiles } from './CloudTask.jsx';
import { useNarrow, usePanel } from './narrow.js';
import { Org, Reading, Unread, useRead } from './Org.jsx';
import { Keyed } from './parts.jsx';
import { Drawer } from './Phone.jsx';
import { go, issuePath } from './route.js';
import { useStored } from './stored.js';

export function RightPanel({ view, onDetail }) {
  const narrow = useNarrow();
  const [hidden, setHidden] = usePanel('right');
  const [tab, setTab] = useStored('right-tab', 'org');
  const panel = useResizable({ defaultSize: 400, minSize: 300, maxSize: 640, autoSaveId: 'pgah-right' });
  useActions({ 'toggle-right': () => setHidden(!hidden) });
  if (hidden) return null;
  const { issue, fileCount } = view;
  const inside = (
    <>
      <TabList value={tab} onChange={setTab} size="md" hasDivider>
        <Tab value="org" label="조직도" />
        <Tab value="files" label="변경 파일" endContent={<Keyed id="changes"><span className="small">{fileCount}</span></Keyed>} />
      </TabList>
      <div className="scroll">{tab === 'org' ? <Org view={view} onDetail={onDetail} /> : view.cloud ? <CloudFiles /> : <Files issue={issue} version={changeKey(view)} />}</div>
    </>
  );
  if (narrow) return <Drawer side="right" label="조직도와 변경 파일">{inside}</Drawer>;
  return (
    <>
      <ResizeHandle resizable={panel} isReversed hasDivider isAlwaysVisible={false} label="오른쪽 패널 폭 바꾸기" />
      <aside className="right" style={{ width: panel.size }} aria-label="조직도와 변경 파일">{inside}</aside>
    </>
  );
}

// 같은 파일을 또 고치면 파일 수는 그대로이고 줄 수만 달라진다. version 이 그것까지 보고 다시 읽게 한다
const Files = ({ issue, version }) => <FileList issueId={issue.id} read={useRead(`/issues/${issue.id}/changes`, version)} />;
export function FileList({ issueId, read }) {
  const files = read.data?.files ?? [];
  return (
    <>
      <Unread what="변경 파일을" read={read} hasOld={files.length > 0} />
      <Reading read={read} />
      {read.data && read.error === null && !files.length && <p className="quiet">아직 바뀐 파일이 없습니다</p>}
      {files.map((file) => <FileLine key={file.path} file={file} onOpen={() => go(`${issuePath(issueId, 'changes')}?file=${encodeURIComponent(file.path)}`)} />)}
    </>
  );
}
