import { useEffect, useRef, useState } from 'react';
import { apiGetHomeExamples } from '../../api/homeExamples';
import { getAuthSessionGeneration } from '../../api/request';
import { showGlobalToast } from '../../stores/toastStore';
import { Button } from '../ui';
import useHomeCardTilt from './useHomeCardTilt';

import { homeExampleCards, selectHomeCards, projectEditedTime } from './HomeRecentProjects';
import canvasIcon from '../../assets/home/new-canvas.svg';
import storyboardIcon from '../../assets/home/new-storyboard.svg';
import defaultCover from '../../assets/project-default-cover.png';
import { normalizeImageUrl } from '../../utils/imageUrl';
function registerReflection(canvas) {
  if (canvas) document.dispatchEvent(new Event('home-reflection-ready'));
}

function useExampleCards(projects, showProjects, onClaimExample) {
  const [examples, setExamples] = useState();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState([]);
  const pending = useRef(new Map());

  const { compact, cards } = selectHomeCards(projects, examples);
  const visible = showProjects && cards.some(card => card.official);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    apiGetHomeExamples({ signal: controller.signal }).then(slots => {
      if (!controller.signal.aborted) setExamples(homeExampleCards(slots));
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setFailed(true);
      showGlobalToast(cause.message || '示例读取失败，请重试', 'error');
    });
    return () => controller.abort();
  }, [attempt, visible]);

  useEffect(() => {
    const claims = pending.current;
    return () => {
      for (const claim of claims.values()) claim.abort();
      claims.clear();
    };
  }, []);

  async function open(slot) {
    if (failed) {
      setFailed(false);
      setAttempt(value => value + 1);
      return;
    }
    const claims = pending.current;
    if (claims.has(slot)) return;
    const controller = new AbortController();
    const session = getAuthSessionGeneration();
    claims.set(slot, controller);
    setBusy([...claims.keys()]);
    try {
      await onClaimExample(slot, controller.signal);
    } finally {
      if (!controller.signal.aborted && session === getAuthSessionGeneration()) {
        claims.delete(slot);
        setBusy([...claims.keys()]);
      }
    }
  }

  return { compact, cards, loading: !examples, failed, busy, open };
}

function exampleDescription(example, card) {
  if (example.failed) return '加载失败 · 点击重试';
  if (example.loading) return '加载示例…';
  if (example.busy.includes(card.slot)) return '领用中…';
  return card.revision == null ? '官方示例 · 敬请期待' : '官方示例';
}

/** Four slots: separate creation entries + two recents, or stacked entries + three recents. */
export default function HomeProjectCards({ projects = [], loading, error, onRetry, onCreateCanvas, onCreateStoryboard, onOpenProject, onClaimExample }) {
  const example = useExampleCards(projects, !loading && !error, onClaimExample);
  const { compact, cards } = example;
  const layoutKey = [compact, loading, error, ...cards.map(card => card.id)].join(':');
  const ref = useHomeCardTilt(true, layoutKey);
  const create = kind => <Button key={kind} variant="secondary" className="home-comparison__card home-comparison__create" onClick={kind === 'canvas' ? onCreateCanvas : onCreateStoryboard} contentClassName="home-comparison__card-content" style={{ outline: 'none' }}>
    <canvas ref={registerReflection} data-home-reflection={kind} width={48} height={12} aria-hidden="true" />
    <img className="home-comparison__card-icon" src={kind === 'canvas' ? canvasIcon : storyboardIcon} alt="" />
    <span className="home-comparison__card-copy"><span className="home-comparison__card-title">{kind === 'canvas' ? '新建画布' : '新建故事板'}</span><span className="home-comparison__card-description">{kind === 'canvas' ? '自由节点，无限空间' : '智能漫剧工作流水线'}</span></span>
  </Button>;
  return <div ref={ref} className="home-comparison__cards" data-card-tilt>
    {compact ? <div className="home-comparison__stack">{create('canvas')}{create('storyboard')}</div> : <>{create('canvas')}{create('storyboard')}</>}
    {loading || error ? <div className="home-comparison__card home-comparison__project-state" role="status">{loading ? '加载最近项目…' : <><span>{error}</span><Button onClick={onRetry}>重试</Button></>}</div> : cards.map(card => {
      const claiming = card.official === true && example.busy.includes(card.slot);
      const unavailable = card.official === true && card.revision == null && !example.failed;
      const edited = projectEditedTime(card);
      // Match the canvas tab: normalized project cover, then its shared default cover.
      const isCanvasProject = card.kind === 'canvas' && !card.official;
      const cover = isCanvasProject ? normalizeImageUrl(card.cover) || defaultCover : card.cover;
      return <button key={card.id} type="button" disabled={unavailable || claiming} aria-busy={claiming}
        className="home-comparison__card home-comparison__example"
        onClick={() => card.official ? example.open(card.slot) : onOpenProject(card)}>
        {cover ? <img key={isCanvasProject ? cover : undefined} className="home-comparison__cover" src={cover} alt=""
          onError={isCanvasProject ? ({ currentTarget }) => {
            if (currentTarget.getAttribute('src') !== defaultCover) currentTarget.src = defaultCover;
          } : undefined}
        /> : <img className="home-comparison__placeholder-icon" src={card.kind === 'canvas' ? canvasIcon : storyboardIcon} alt="" />}
        <span className="home-comparison__card-copy"><span className="home-comparison__card-title">{card.name}</span><span className="home-comparison__card-description">{card.official ? exampleDescription(example, card) : (edited ? <time dateTime={edited.replace(' ', 'T') + '+08:00'}>{edited.slice(0, 16)}</time> : '最近编辑时间未知')}</span></span>
      </button>;
    })}
  </div>;
}
