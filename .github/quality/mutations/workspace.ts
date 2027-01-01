import { shared, type MutationSuite } from "../mutation-case.ts";

export const merge: MutationSuite = {
  name: "merge",
  client: [
    {
      spec: "apps/server/tests/integration/workspace/workspace.test.ts",
      file: "runtime/workspace/staging.rs",
      from: "if version(path, old, new) != *expected {",
      to: "if expected.is_empty() {",
      pattern: "^staging checks the actual index blobs",
      messages: ["Reject a different blob produced while staging"],
    },
    {
      spec: "apps/server/tests/integration/workspace/workspace.test.ts",
      file: "runtime/workspace/repository.rs",
      from: "if !state.markers.is_empty()",
      to: "if false",
      pattern: "^complete merge checks the reviewed index",
      messages: ["Reject staged conflict markers without explicit review"],
    },
    {
      spec: "apps/server/tests/integration/workspace/workspace.test.ts",
      file: "runtime/workspace/repository/resolution.rs",
      from: "if review.version != version {",
      to: "if version.is_empty() {",
      pattern: "^conflict resolution protects newer edits",
      messages: ["Reject a preview of different saved bytes"],
    },
  ],
  dependencies: ["apps/server/src/runtime/workspace/repository/conflicts.rs"],
};

export const checkpoints: MutationSuite = {
  name: "checkpoints",
  client: [
    {
      spec: "apps/server/tests/integration/projects/turn-snapshots.test.ts",
      file: "runtime/workspace/turns/restore.rs",
      from: "r.owns(viewer, &preview, &key.id) && r.shown == r.pending.len()",
      to: "r.token == preview && r.shown == r.pending.len()",
      pattern: "^restore a reviewed subset or all shell edits",
      messages: ["Reject a different viewer's preview"],
    },
    {
      spec: "apps/server/tests/integration/projects/code-checkpoints.test.ts",
      file: "runtime/workspace/checkpoints.rs",
      from: "if preview != edit.preview {",
      to: "if preview.is_empty() {",
      pattern: "^a checkpoint restores only the selected tracked edit",
      messages: ["Reject an unrelated preview before replacing the file"],
    },
  ],
  dependencies: [
    "apps/server/src/runtime/workspace/document.rs",
    "apps/server/src/runtime/workspace/turns.rs",
    "apps/server/src/runtime/workspace/turns/storage.rs",
    "apps/server/src/runtime/conversations/lifecycle.rs",
  ],
};

const githubClientTest = "apps/server/tests/integration/projects/github.test.ts";

export const github: MutationSuite = {
  name: "github",
  client: [
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/draft.rs",
      from: '"githubLinks": [link]',
      to: '"githubLinks": []',
      pattern: "^issue drafts keep one linked unsent thread",
      messages: ["Reuse the linked issue across viewers"],
    },
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/trends.rs",
      from: "if old.attempt > run.attempt {",
      to: "if old.attempt == run.attempt {",
      pattern: "^trends count only decisive latest attempts",
      messages: ["count the latest attempt across pages and exclude blocked jobs"],
    },
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/write.rs",
      from: 'if verify_head(repo, Pull, &id, &head).await?.state != "open" {',
      to: 'let _ = head; if current(repo, Pull, &id).await?.state != "open" {',
      pattern: "^a review reply stays on its root and rejects stale, malformed or foreign targets$",
      messages: ["Reject a reply after the pull head changes"],
    },
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/search.rs",
      from: "Ok(pulls)",
      to: "Ok(Vec::new())",
      pattern: "^title search returns only numbered open pulls from the current origin$",
      messages: ["Keep both matching pull numbers outside the recent page"],
    },
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/write.rs",
      from: "let (method, path, body, reply_to) = match self {",
      to: "if matches!(&self, Self::Start { .. }) { return Ok(GithubReceipt::default()); } let (method, path, body, reply_to) = match self {",
      pattern: "^line discussions validate the selected patch and resolve only the chosen thread$",
      messages: ["Post the discussion on the selected changed line"],
    },
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/write.rs",
      from: "|| state.revision != revision",
      to: "",
      pattern: "^line discussions validate the selected patch and resolve only the chosen thread$",
      messages: ["Reject resolution after a reply edit"],
    },
    {
      spec: githubClientTest,
      file: "runtime/workspace/github/write.rs",
      from: "reviews::resolve(&node).await?;",
      to: "let _ = node;",
      pattern: "^line discussions validate the selected patch and resolve only the chosen thread$",
      messages: ["Resolve the selected discussion on GitHub"],
    },
  ],
  dependencies: [
    "apps/server/src/runtime/workspace/github/lines.rs",
    "apps/server/src/runtime/workspace/github/reviews.rs",
    "apps/server/src/runtime/workspace/github/read.rs",
    "apps/server/src/runtime/workspace/github/watch.rs",
  ],
};

const diffCommentsClientTest = "apps/server/tests/integration/conversations/diff-comments.test.ts";

export const diffComments: MutationSuite = {
  name: "diff-comments",
  client: [
    {
      spec: diffCommentsClientTest,
      file: shared.queueReview,
      from: "|| !self.outbox.images.iter().map(|item| &item.id).eq(ids)",
      to: "",
      pattern: "^browser feedback saves every crop",
      messages: ["Reject browser feedback when the attachment list changed"],
    },
    {
      spec: diffCommentsClientTest,
      file: shared.queueReview,
      from: "self.outbox_mut().images.truncate(ids.len());",
      to: "self.outbox_mut().images.pop();",
      pattern: "^browser feedback saves every crop",
      messages: ["A refused save must remove the uncommitted screenshot"],
    },
    {
      spec: diffCommentsClientTest,
      file: shared.queueReview,
      from: "find(|(key, _)| key == &id)",
      to: "find(|_| false)",
      pattern: "^(diff|plan) comment receipts survive restart",
      messages: [
        "A saved diff comment must not be appended twice",
        "A saved comment must not be appended twice",
      ],
    },
    {
      spec: diffCommentsClientTest,
      file: shared.queueReview,
      from: "current.as_ref() == Some(&version)",
      to: "true || current.as_ref() == Some(&version)",
      pattern: "^plan comment receipts survive restart",
      messages: ["Do not save an unconfirmed quote from a missing plan"],
    },
    {
      spec: diffCommentsClientTest,
      file: shared.connection,
      from: "Ok(value) if publish_first =>",
      to: "Ok(value) if publish_first && false =>",
      pattern: "^plan comment receipts survive restart",
      messages: ["Deliver the saved draft before acknowledging plan feedback"],
    },
  ],
  dependencies: ["libs/testing/phone-host.ts"],
};
