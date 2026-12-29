import "./turnChanges.css";

/** What a turn changed, under the turn itself, so a player sees that their action counted. */
export function TurnChanges({ changes }: { changes: readonly string[] | undefined }) {
  if (!changes?.length) return null;
  return (
    <div className="turn-changes">
      <p>What changed</p>
      <ul aria-label="What changed">
        {changes.map((change, index) => (
          <li key={index}>{change}</li>
        ))}
      </ul>
    </div>
  );
}
