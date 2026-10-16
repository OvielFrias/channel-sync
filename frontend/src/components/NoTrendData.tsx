/** Shown when no real (non-mock) Meta or Shopify days are stored for the selection. */
export function NoTrendData({ scope }: { scope: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#23304a] bg-[#111827]/50 p-8 text-center text-[#8b9cba]">
      <p className="text-sm font-medium">No synced data for {scope} in this range.</p>
      <p className="mt-1 text-xs text-[#5d6d8a]">
        Link a Meta ad account or Shopify store under Client Accounts, then run Sync to import its daily numbers.
      </p>
    </div>
  );
}
