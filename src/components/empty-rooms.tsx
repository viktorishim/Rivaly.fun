import { Card, EmptyState } from "./ui/surfaces";
import { Button, ButtonLink } from "./ui/button";

// What every room surface shows when there are no real rooms to show —
// never filler. A room without opponents isn't a room, so the empty state's
// only job is to make starting one the obvious next move.
export function EmptyRooms({ title = "No rooms yet", body = "Be the first — put your call up against someone else's in seconds." }: { title?: string; body?: string }) {
  return (
    <Card padded={false}>
      <EmptyState
        title={title}
        body={body}
        action={
          <ButtonLink href="/rooms/create" variant="primary" size="lg">
            Create a room
          </ButtonLink>
        }
      />
    </Card>
  );
}

/** Couldn't be reached and there's nothing from before to show. It also tries again by itself. */
export function LoadFailed({ what = "rooms", onRetry }: { what?: string; onRetry: () => void }) {
  return (
    <div role="status">
      <EmptyState
        title="Can’t connect"
        body={`We couldn’t load the ${what}. Check your connection.`}
        action={
          <Button variant="secondary" size="lg" onClick={onRetry}>
            Try again
          </Button>
        }
      />
    </div>
  );
}
