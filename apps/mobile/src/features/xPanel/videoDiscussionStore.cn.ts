import { readStoredJson, writeStoredJson } from "./browserStorage.cn";
import {
  configureVideoDiscussionStorage,
  loadVideoDiscussions,
  promoteVideoDiscussionDraft,
  recordVideoDiscussionDraft,
  removeVideoDiscussion,
  touchVideoDiscussion,
} from "./videoDiscussion.cn";

configureVideoDiscussionStorage({
  readJson: readStoredJson,
  writeJson: writeStoredJson,
});

export {
  loadVideoDiscussions,
  promoteVideoDiscussionDraft,
  recordVideoDiscussionDraft,
  removeVideoDiscussion,
  touchVideoDiscussion,
};
