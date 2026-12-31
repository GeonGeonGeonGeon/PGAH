// 화면의 한 부분이 그리다 오류를 내면 그 부분에만 안내와 '다시 열기' 를 보인다. 막는 곳이 없으면 React 는 화면 전체를 비운다.
// 정상일 때는 태그를 더하지 않아 배치가 그대로다.
import { Component } from 'react';
import { Button } from '@astryxdesign/core/Button';

const LONG = 200;
const why = (error) => String(error?.message || error || '').split('\n')[0].trim().slice(0, LONG) || '알 수 없음';
const QUIET_MS = 1000; // 닫으면 한 번 다시 그려 본다. 이 안에 또 난 오류는 방금 닫은 그것이라 다시 띄우지 않는다
const FINE = { failed: null, closedAt: -QUIET_MS };

// name: 어느 부분인지.
// at: 안내가 들어갈 자리. whole 전체, main 가운데, 나머지는 layout.css 의 .guard 에 있는 이름이다.
// of: 지금 보이는 것. 바뀌면 안내를 거두고 새로 그린다.
// onOpen: 다시 열기로 풀렸을 때. onClose: 주면 안내를 닫을 수 있다. isHidden: 접혀서 안 보이는 부분이라 안내도 띄우지 않는다
export class Guard extends Component {
  state = FINE;

  static getDerivedStateFromError(error) { return { failed: { error, at: performance.now() } }; }

  // of 가 바뀐 것은 여기서 본다. 그리는 중에 보면 옮겨 간 곳도 오류를 낼 때 안내를 거두고 또 그리기를 되풀이한다
  componentDidUpdate(props, { failed: before }) {
    const { failed } = this.state;
    if (failed && failed === before && props.of !== this.props.of) this.reopen();
    if (before && !failed) this.props.onOpen?.();
  }

  reopen = () => this.setState(FINE);

  close = () => { this.props.onClose(); this.setState({ failed: null, closedAt: performance.now() }); };

  render() {
    const { failed, closedAt } = this.state;
    const { name, at = 'inline', isHidden = false, onClose = null, children } = this.props;
    if (!failed) return children;
    if (isHidden || failed.at - closedAt < QUIET_MS) return null;
    const isWhole = at === 'whole';
    const box = (
      <section className="box bad" role="alert">
        <h3>{name}에 오류가 났습니다</h3>
        <div className="quiet">{isWhole ? '실행 중인 일은 끊기지 않고, 쓰던 글도 남아 있습니다.' : '이 부분만 멈췄습니다. 나머지 화면은 계속 쓸 수 있습니다.'}</div>
        <div className="small">까닭: {why(failed.error)}</div>
        <div className="acts">
          <Button size="sm" variant="primary" label="다시 열기" aria-label={`${name} 다시 열기`} onClick={this.reopen} />
          {isWhole && <Button size="sm" label="화면 새로 고침" onClick={() => location.reload()} />}
          {onClose && <Button size="sm" variant="ghost" label="닫기" aria-label={`${name} 오류 안내 닫기`} onClick={this.close} />}
        </div>
      </section>
    );
    if (!isWhole && at !== 'main') return <div className={`guard ${at}`}>{box}</div>;
    const main = <main className="main"><div className="body">{box}</div></main>;
    return isWhole ? <div className="app">{main}</div> : main;
  }
}
