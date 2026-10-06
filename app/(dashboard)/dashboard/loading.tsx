/**
 * Mirrors the dashboard's own shape — a tinted counter row, then the donut and bar
 * chart side by side — so the first paint is already the right colour and nothing
 * jumps when the numbers arrive.
 */
const COUNTER_TONES = [
  'crm-stat-card--green',
  'crm-stat-card--blue',
  'crm-stat-card--amber',
  'crm-stat-card--rose',
];

export default function DashboardLoading() {
  return (
    <div className="space-y-8">
      <div className="h-9 w-48 animate-pulse rounded-lg bg-zinc-200 dark:bg-zinc-800" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {COUNTER_TONES.map((tone) => (
          <div key={tone} className={`crm-stat-card ${tone} h-28 animate-pulse rounded-xl border`} />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="h-64 animate-pulse rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950" />
        <div className="h-64 animate-pulse rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950" />
      </div>
    </div>
  );
}
