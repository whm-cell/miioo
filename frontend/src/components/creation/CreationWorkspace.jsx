/** 工作台的工具栏、历史和固定在底边的创作输入区。 */
import { useState } from 'react';
import RemoteReadStatus from '../feedback/RemoteReadStatus';
import CreationToolbar from './CreationToolbar';
import CreationResultState from './CreationResultState';
import CreationEmptyState from './CreationEmptyState';
import CreationInputDock from './CreationInputDock';
import CreationLoginEmptyState from './CreationLoginEmptyState';
import { CREATION_TABS } from './CreationTabs';

export default function CreationWorkspace({ loggedIn, tab, toolbar, grid, renderInput, onLoginClick }) {
  const [expanded, setExpanded] = useState(false);
  const hasResults = grid.cards.length > 0 || grid.jobs?.length > 0 || grid.submitting || grid.loading || grid.loadingError;
  return (
    <div className="flex h-full min-h-[0px] flex-[1_1_0%] flex-col self-stretch overflow-clip pb-[24px] pr-[24px] text-[12px] leading-[16px] antialiased">
      <div data-creation-workspace className="flex min-h-0 flex-1 flex-col self-stretch overflow-clip rounded-[16px] border border-[#FFFFFF14] bg-[#161616]">
        <div className="flex shrink-0 flex-col self-stretch"><CreationToolbar tabs={CREATION_TABS} activeTab={tab} {...toolbar} /></div>
        <div className="relative flex min-h-[0px] flex-[1_1_0%] flex-col self-stretch overflow-clip">
          {loggedIn && grid.loadingError && <RemoteReadStatus error={grid.loadingError} onRetry={grid.onRetry} />}
          {!loggedIn ? <CreationLoginEmptyState onLoginClick={onLoginClick} /> : <>
            {hasResults ? <CreationResultState key={tab} {...grid} /> : <CreationEmptyState genType={tab} />}
            {hasResults && <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-1/2"
              style={{ background: 'linear-gradient(to bottom, transparent, #161616)' }} />}
            <CreationInputDock expanded={tab === 'dubbing' && expanded}
              collapsedWidth={hasResults ? 'min(800px, calc(100% - 64px))' : 'min(800px, 100%)'} zIndex={2}>
              {renderInput(expanded, setExpanded)}
            </CreationInputDock>
          </>}
        </div>
      </div>
    </div>
  );
}
