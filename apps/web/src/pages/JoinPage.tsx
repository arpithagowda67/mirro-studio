import { useNavigate, useParams } from "react-router";
import { Button, ErrorNote, Loading } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { roleLabel, type Role } from "../lib/roles.ts";
import { useLoad } from "../lib/useLoad.ts";
import { useSubmit } from "../lib/useSubmit.ts";

/** Where a share link leads. Joining is a deliberate click, so opening a link changes nothing by itself. */
export function JoinPage() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { data, error } = useLoad<{ title: string; role: Role }>(`/share/${token}`);
  const { busy, error: joinError, submit } = useSubmit();

  if (error) {
    return (
      <div className="mx-auto max-w-md">
        <ErrorNote>{error}</ErrorNote>
      </div>
    );
  }
  if (!data) return <Loading />;
  return (
    <div className="mx-auto max-w-md space-y-5 rounded-2xl border border-line bg-white p-8">
      <div>
        <h1 className="text-xl font-semibold break-words">{data.title}</h1>
        <p className="mt-2 text-sm text-muted">
          You've been invited to this board. The link gives you the {roleLabel[data.role].toLowerCase()} role.
        </p>
      </div>
      <ErrorNote>{joinError}</ErrorNote>
      <Button
        busy={busy}
        onClick={() =>
          void submit(async () => {
            const { boardId } = await api<{ boardId: string }>(`/share/${token}/join`, "POST");
            void navigate(`/boards/${boardId}`, { replace: true });
          })
        }
      >
        Open board
      </Button>
    </div>
  );
}
