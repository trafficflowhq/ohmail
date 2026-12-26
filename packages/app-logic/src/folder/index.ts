/** The door of `folder`: one of the mailbox's own folders, read in place beside the reader. */
export {
  FolderModelContext,
  useFolderList,
  useFolderModel,
  type FolderInput,
  type FolderModel,
  type FolderMove,
} from "./model.js";
export {
  folderMoveRefusal,
  folderStanding,
  foldersToMoveInto,
  folderWaitingRefusal,
  moveIntoFolder,
  moveLettersIntoFolder,
  MOVE_WAITS_FOR_CREATE_MS,
  untilFolderMade,
  type FolderMoveWords,
  type FolderStanding,
  type MirrorWatch,
  type FolderToMoveInto,
  type MoveMailbox,
  type MovePressSeam,
} from "./move.js";
export {
  FIND_FROM,
  foldOf,
  hasManyFolderRoots,
  LISTED_WHOLE,
  listsEveryFolder,
  matchingFolders,
  RECENT_SIZE,
  SHELF_SIZE,
  shelfInPlace,
  shelfKeyOf,
  shelfOf,
  treeOrder,
  usedNow,
  type FoldGroup,
  type FoldRow,
  type ShelfFacts,
} from "./shelf.js";
export { useFolderLive, useFolderRailLive, type FolderLiveOwn } from "./live.js";
export { folderCommandProblem } from "./command-name.js";
export { folderCommands } from "./commands.js";
