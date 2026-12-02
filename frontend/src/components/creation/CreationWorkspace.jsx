/** 工作台的工具栏、历史和固定在底边的创作输入区。 */
import { useState } from 'react';
import RemoteReadStatus from '../feedback/RemoteReadStatus';
import CreationToolbar from './CreationToolbar';
import CreationResultState from './CreationResultState';
import CreationEmptyState from './CreationEmptyState';
import CreationInputDock from './CreationInputDock';
import CreationLoginEmptyState from './CreationLoginEmptyState';
import { CREATION_TABS } from './CreationTabs';

export default function CreationWorkspace({ loggedIn, tab, toolbar, grid, renderInput, notice, onLoginClick }) {
  const [expanded, setExpanded] = useState(false);
  const hasResults = grid.cards.length > 0 || grid.loading || grid.loadingError || notice;
  return (
    <div className="flex h-full min-h-[0px] flex-[1_1_0%] flex-col self-stretch overflow-clip pb-[24px] pr-[24px] text-[12px] leading-[16px] antialiased">
      <div className="flex min-h-[0px] flex-1 flex-col self-stretch overflow-clip rounded-[16px] border border-stroke-normal bg-surface-card">
        <CreationToolbar tabs={CREATION_TABS} activeTab={tab} {...toolbar} />
        {loggedIn && grid.loadingError && <RemoteReadStatus error={grid.loadingError} onRetry={grid.onRetry} />}
        {loggedIn && notice}
        <div className="relative flex min-h-[0px] flex-[1_1_0%] flex-col self-stretch overflow-clip">
          {!loggedIn ? <CreationLoginEmptyState onLoginClick={onLoginClick} /> : <>
            {hasResults ? <CreationResultState key={tab} {...grid} /> : <CreationEmptyState genType={tab} />}
            {hasResults && <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-1/2 bg-gradient-to-b from-transparent to-surface-card" />}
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
