import { useSession } from "../lib/session.ts";
import { userIdOf } from "../lib/token.ts";
import { getLiveBoard, holdLiveBoard, isBoardId } from "./openBoards.ts";

// Imported first by main.tsx. When the page is opened at a board, this starts connecting to it before
// the rest of the app has even started. The page then finds the same connection.

/** By then the page holds the board itself, or it shows something else. */
const LET_GO_MS = 10_000;

const boardId = /^\/boards\/([^/]+)\/?$/.exec(location.pathname)?.[1];
const { token } = useSession.getState();
const userId = token && userIdOf(token);
if (isBoardId(boardId) && userId) setTimeout(holdLiveBoard(getLiveBoard(userId, boardId)), LET_GO_MS);
