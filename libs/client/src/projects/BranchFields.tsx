import type { WorktreeBase } from "@tuki/protocol";
import "./worktrees.css";

function branchLabel(name: string) {
  return name.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\//, "Remote · ");
}

export function BranchFields({
  branch,
  setBranch,
  bases,
  selected,
  setRef,
}: {
  branch: string;
  setBranch: (branch: string) => void;
  bases: WorktreeBase[];
  selected: string;
  setRef: (name: string) => void;
}) {
  return (
    <>
      <label>
        New branch
        <input
          value={branch}
          maxLength={240}
          required
          placeholder="feature/my-task"
          onChange={(e) => setBranch(e.target.value)}
        />
      </label>
      <label>
        Start from
        <select value={selected} onChange={(e) => setRef(e.target.value)}>
          {!selected && <option value="">Requested branch unavailable. Choose another</option>}
          {bases.map((b) => (
            <option value={b.name} key={b.name}>
              {branchLabel(b.name)} · {b.commit.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
