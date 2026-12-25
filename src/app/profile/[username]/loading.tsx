import { Skeleton } from "@/components/ui";

// Shown the instant a profile is tapped, shaped like the page: cover, avatar
// over its edge, name, two buttons, the record.
export default function ProfileLoading() {
  return (
    <main className="mx-auto max-w-4xl px-4 pb-12 md:px-6 md:pt-8 lg:max-w-[728px]">
      <div className="-mx-4 md:mx-0">
        <Skeleton className="h-32 rounded-none md:h-52" />
      </div>
      <span className="relative -mt-11 block h-[88px] w-[88px] rounded-full bg-surface-3 outline outline-4 outline-background md:mx-4" />
      <div className="md:px-4">
        <Skeleton className="mt-3 h-7 w-1/2" />
        <Skeleton className="mt-2 h-4 w-2/3" />
        <div className="mt-4 grid grid-cols-2 gap-2 md:w-72">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      </div>
      <Skeleton className="mt-5 h-40 rounded-card" />
    </main>
  );
}
