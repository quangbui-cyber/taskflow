export function worksheetTargetCell(lengths: number[], row: number, column: number, key: string) {
  if (!lengths.length || !lengths[row]) return null;
  if (key === "ArrowUp") row = Math.max(0, row - 1);
  else if (key === "ArrowDown") row = Math.min(lengths.length - 1, row + 1);
  else if (key === "ArrowLeft") column = Math.max(0, column - 1);
  else if (key === "ArrowRight") column = Math.min(lengths[row] - 1, column + 1);
  else return null;
  return { row, column: Math.min(column, lengths[row] - 1) };
}
