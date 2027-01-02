import { memo } from "react";
import { tacticalPointKey, type TacticalMapPoint, type TacticalMapProjection } from "./models";

export interface TacticalMapTextTableProps {
  readonly projection: TacticalMapProjection;
  readonly label: string;
  readonly onSelect: (point: TacticalMapPoint) => void;
}

/**
 * Text equivalent of the map. Memoised so that pan and zoom updates in the parent do not re-render it: it depends
 * only on the projection, the label and the callback.
 */
export const TacticalMapTextTable = memo(function TacticalMapTextTable({
  projection,
  label,
  onSelect,
}: TacticalMapTextTableProps) {
  return (
    <table aria-label={`${label} as a list`}>
      <caption>The squares you know, and who is on them</caption>
      <thead>
        <tr>
          <th scope="col">Square</th>
          <th scope="col">Ground</th>
          <th scope="col">In sight</th>
          <th scope="col">Who is there</th>
        </tr>
      </thead>
      <tbody>
        {projection.tiles.map((tile) => {
          const occupants = projection.tokens.filter(
            (token) =>
              tile.position.x >= token.position.x &&
              tile.position.x < token.position.x + token.footprint.width &&
              tile.position.y >= token.position.y &&
              tile.position.y < token.position.y + token.footprint.height,
          );
          return (
            <tr key={tacticalPointKey(tile.position)}>
              <th scope="row">
                <button type="button" onClick={() => onSelect(tile.position)}>
                  {tile.position.x + 1}, {tile.position.y + 1}
                </button>
              </th>
              <td>{tile.terrain}</td>
              <td>{tile.visibility}</td>
              <td>{occupants.map((token) => token.label).join(", ") || "Nobody"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
});
