import { GoalIcon } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { ApiService } from '@/services/apiService';
import type { ResearchGoal } from '@/hooks/useResearchGoals';

interface GoalSummary {
  notebookId: string;
  notebookTitle: string;
  total: number;
  active: number;
  completed: number;
  paused: number;
  recentTitles: { id: string; title: string; status: string; progressPct: number }[];
}

interface GoalsPulseProps {
  notebooks: { id: string; title?: string | null }[];
}

const GoalsPulse = ({ notebooks }: GoalsPulseProps) => {
  const { session } = useAuth();
  const isAuthenticated = !!session?.access_token;

  const notebookList = notebooks.slice(0, 6);

  const { data: goalSummaries, isLoading: loadingGoals } = useQuery({
    queryKey: ['dashboard-goals-pulse', session?.user?.id, notebookList.map(({id, title}) => [id, title])],
    queryFn: async () => {
      const summaries: GoalSummary[] = [];
      let unavailable = false;
      for (const nb of notebookList) {
        try {
          const res = await ApiService.fetchResearchGoals(nb.id, session!.access_token, { includeArchived: false });
          const goals = res.goals || [];
          if (goals.length === 0) continue;
          const active = goals.filter((g: ResearchGoal) => g.status === 'active' || !g.status).length;
          const completed = goals.filter((g: ResearchGoal) => g.status === 'completed').length;
          const paused = goals.filter((g: ResearchGoal) => g.status === 'paused').length;
          summaries.push({
            notebookId: nb.id,
            notebookTitle: nb.title || 'Untitled notebook',
            total: goals.length,
            active,
            completed,
            paused,
            recentTitles: goals.slice(0, 3).map((g: ResearchGoal) => ({
              id: g.id, title: g.title, status: g.status || 'active', progressPct: g.progress_pct || 0
            })),
          });
        } catch {
          unavailable = true;
        }
      }
      return { summaries, unavailable };
    },
    enabled: isAuthenticated && notebookList.length > 0,
    staleTime: 60_000,
  });

  if (!isAuthenticated) return null;
  if (loadingGoals) {
    return (
      <div className="bg-white dark:bg-card border border-gray-100 dark:border-border rounded-2xl p-5 shadow-sm space-y-4">
        <div className="h-4 bg-gray-100 dark:bg-muted animate-pulse rounded w-1/3" />
        <div className="space-y-2">
          <div className="h-10 bg-gray-100 dark:bg-muted animate-pulse rounded-xl" />
          <div className="h-10 bg-gray-100 dark:bg-muted animate-pulse rounded-xl" />
        </div>
      </div>
    );
  }

  const summaries = goalSummaries?.summaries ?? [];
  const unavailable = goalSummaries?.unavailable;
  const totals = summaries.reduce(
    (acc, s) => ({
      active: acc.active + s.active,
      completed: acc.completed + s.completed,
      paused: acc.paused + s.paused,
    }),
    { active: 0, completed: 0, paused: 0 }
  );

  if (summaries.length === 0) {
    return (
      <div className="bg-white dark:bg-card border border-gray-100 dark:border-border rounded-2xl p-5 shadow-sm">
        <div className="flex items-center justify-between border-b border-gray-50 dark:border-border/30 pb-3 mb-4">
          <h3 className="font-bold text-gray-900 dark:text-foreground text-sm flex items-center gap-2">
            <span className="w-6 h-6 rounded-md bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/40 flex items-center justify-center">
              <GoalIcon aria-hidden="true" size="1em" className="text-indigo-600 dark:text-indigo-400 text-[10px]" />
            </span>
            <span>Research Goals</span>
          </h3>
        </div>
        <div className="text-center py-6">
          <div className="w-10 h-10 mx-auto rounded-full bg-gray-50 dark:bg-muted flex items-center justify-center mb-2">
            <GoalIcon aria-hidden="true" size="1em" className="text-gray-300 dark:text-muted-foreground/40 text-base" />
          </div>
          <p className="text-sm font-bold text-gray-700 dark:text-foreground">
            {unavailable ? 'Goals unavailable' : notebookList.length < notebooks.length ? 'No goals in recent notebooks' : 'No goals yet'}
          </p>
          <p className="text-sm leading-5 text-gray-600 dark:text-muted-foreground mt-1 max-w-[260px] mx-auto">
            {unavailable ? 'We couldn’t load your goals. Try again in a moment.' : 'Open a notebook and choose Research Goals in Studio to add a goal.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-card border border-gray-100 dark:border-border rounded-2xl p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between border-b border-gray-50 dark:border-border/30 pb-3">
        <h3 className="font-bold text-gray-900 dark:text-foreground text-sm flex items-center gap-2">
          <span className="w-6 h-6 rounded-md bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/40 flex items-center justify-center">
            <GoalIcon aria-hidden="true" size="1em" className="text-indigo-600 dark:text-indigo-400 text-[10px]" />
          </span>
          <span>Research Goals</span>
        </h3>
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <span className="bg-indigo-50 text-indigo-600 px-2 py-0.5 rounded-full">{totals.active} active</span>
          {totals.completed > 0 && (
            <span className="bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full">{totals.completed} done</span>
          )}
        </div>
      </div>

      {unavailable && <p role="status" className="text-sm text-gray-600 dark:text-muted-foreground">Some goals couldn’t load.</p>}
      <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
        {summaries.map((s) => (
          <div key={s.notebookId} className="border border-gray-100 dark:border-border rounded-xl p-3 hover:border-indigo-100 dark:hover:border-indigo-900/50 transition-all">
            <div className="flex items-center justify-between mb-2">
              <Link
                to={`/notebook/${s.notebookId}`}
                className="text-sm font-bold text-gray-800 dark:text-foreground hover:text-indigo-600 dark:hover:text-indigo-400 truncate flex-1 min-w-0"
              >
                {s.notebookTitle}
              </Link>
              <span className="text-xs text-gray-600 dark:text-muted-foreground tabular-nums flex-shrink-0 ml-2">
                {s.completed}/{s.total} done
              </span>
            </div>
            <div className="space-y-1.5">
              {s.recentTitles.map((g) => (
                <div key={g.id} className="flex items-center gap-2">
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                    g.status === 'completed' ? 'bg-emerald-500' :
                    g.status === 'paused' ? 'bg-amber-500' : 'bg-indigo-500'
                  }`} />
                  <span className={`text-sm truncate flex-1 min-w-0 ${
                    g.status === 'completed' ? 'text-gray-600 dark:text-muted-foreground line-through' : 'text-gray-700 dark:text-muted-foreground'
                  }`}>
                    {g.title}{g.status === 'paused' && ' (paused)'}
                  </span>
                  {g.progressPct > 0 && g.progressPct < 100 && (
                    <span className="text-xs text-gray-600 dark:text-muted-foreground tabular-nums flex-shrink-0">{g.progressPct}%</span>
                  )}
                </div>
              ))}
            </div>
            {s.total > 0 && (
              <div role="progressbar" aria-label={`Completed goals in ${s.notebookTitle}`}
                aria-valuenow={Math.round((s.completed / s.total) * 100)}
                className="mt-2 h-1 bg-gray-100 dark:bg-muted rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 to-indigo-400 rounded-full transition-all"
                  style={{ width: `${(s.completed / s.total) * 100}%` }}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default GoalsPulse;
