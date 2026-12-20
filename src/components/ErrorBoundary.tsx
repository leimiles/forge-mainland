import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '地图渲染或状态同步发生异常',
    };
  }

  componentDidCatch(error: Error) {
    console.error('[Jiuzhou Workbench ErrorBoundary]', error);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleResetStorageAndReload = () => {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('jiuzhou_slg_workbench')) {
          localStorage.removeItem(k);
        }
      }
    } catch {
      // Ignore storage access errors
    }
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="h-screen w-screen bg-[#0B1117] text-[#E6EDF3] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-[#243242] bg-[#101822] p-6 shadow-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
            <h1 className="text-base font-semibold text-[#F5D38E]">九州舆图工作台已保护性恢复</h1>
          </div>
          <p className="text-xs leading-relaxed text-[#9FB0C3]">
            检测到渲染异常或缓存状态冲突，已阻止白屏。你可以直接重新加载，或清除本地草稿后恢复默认历史底图。
          </p>
          {this.state.message && (
            <div className="rounded-md bg-[#0B1117] border border-[#1E2A38] px-3 py-2 text-[11px] font-mono text-rose-300 break-all">
              {this.state.message}
            </div>
          )}
          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 rounded-md bg-[#D99B26] hover:bg-[#E5A935] text-[#0B1117] font-semibold text-xs py-2 px-3 transition-colors cursor-pointer"
            >
              重新加载地图
            </button>
            <button
              type="button"
              onClick={this.handleResetStorageAndReload}
              className="flex-1 rounded-md border border-[#2B3B4E] hover:border-[#425872] bg-[#15202D] text-[#D8E2EC] font-medium text-xs py-2 px-3 transition-colors cursor-pointer"
            >
              重置草稿并恢复默认
            </button>
          </div>
        </div>
      </div>
    );
  }
}
