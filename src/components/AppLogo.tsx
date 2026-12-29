import { NexisMark } from "@nexis/design";
import { cn } from "@/lib/utils";

/** The family heptagram. The launcher icon dresses it (public/logo.svg). */
export function AppLogo({ className }: { className?: string }) {
  return <NexisMark className={cn("size-5 text-foreground", className)} />;
}
