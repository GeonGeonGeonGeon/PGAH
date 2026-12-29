// 배정이 일하는 폴더의 번호(area). 원본에서 일하면 프로젝트의 번호, 사본에서 일하면 사본 번호의 음수다.
// 파일 자리, 명령 기록, 변경 기록은 같은 폴더에서 일하는 배정끼리만 견준다. 사본 방식을 쓰지 않으면 늘 프로젝트의 번호라 이 기능이 없을 때와 같다.
import { projectOf } from './states.js';

export const areaOf = (hub, assignment) => (assignment.copy_id ? -assignment.copy_id : projectOf(hub, assignment.issue_id).id);
export const seatArea = (seat) => (seat.copy_id ? -seat.copy_id : seat.project_id);
export const copyIdOf = (area) => (area < 0 ? -area : null);
export const projectIdOf = (hub, area) => (area < 0 ? hub.store.get('copies', -area).project_id : area);
export const rootOfArea = (hub, area) => (area < 0 ? hub.store.get('copies', -area).root : hub.store.get('projects', area).path);
export const copyOf = (hub, assignment) => (assignment?.copy_id ? hub.store.get('copies', assignment.copy_id) : null);
export const folderOf = (hub, assignment) => rootOfArea(hub, areaOf(hub, assignment));
// 실행이 바꾼 파일을 적는 표. 사본에서 바꾼 것은 원본에 합치기 전까지 문제의 변경이 아니라 따로 적는다
export const tableOf = (area) => (area < 0 ? 'copy_changes' : 'snapshots');
