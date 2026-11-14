export function TenantNotFound({ slug }: { slug: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-12 dark:bg-slate-950">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-10 text-center shadow-lg dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800">
          <svg className="h-8 w-8 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
          </svg>
        </div>
        <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
          Workspace not found
        </h1>
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
          <strong>{slug}.toplegen.com</strong> does not exist or has been deleted.
        </p>
        <div className="mt-8 grid gap-3">
          <a
            href="https://portal.toplegen.com/register"
            className="rounded-lg bg-[#2f6bff] px-6 py-3 text-sm font-medium text-white transition hover:bg-[#1f56e6]"
          >
            Create a new workspace
          </a>
          <a
            href="https://toplegen.com"
            className="rounded-lg border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            Go to toplegen.com
          </a>
        </div>
      </div>
    </main>
  );
}
