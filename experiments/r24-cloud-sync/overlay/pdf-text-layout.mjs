// Bundled into the Shanghai candidate's copy of the QA3 PDF reader by stage-site.py.
const pdfNumber = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)`;
const pdfTextTokens = new RegExp(
  String.raw`(\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|\[(?:[\s\S]*?)\])\s*(Tj|TJ|'|")` +
  String.raw`|(?:^|[\s()<>\[\]/%])(${pdfNumber}(?:\s+${pdfNumber}){0,5})\s+(Tm|Td|TD|TL)\b|(T\*)`, 'g',
);

function differentPdfBaseline(previous, a, b, x, y) {
  // (a, b) points along the baseline. Its normal detects a new line even
  // when the writer rotated the text. Account for coordinate rounding.
  const length = Math.hypot(previous.a, previous.b);
  return Math.abs(previous.a * (y - previous.y) - previous.b * (x - previous.x)) > length * 0.0001 ||
    Math.abs(previous.a * b - previous.b * a) > length * Math.hypot(a, b) * 0.0001 ||
    previous.a * a + previous.b * b <= 0;
}

// Each null marks a line break. Other values are the original string or array operands.
export function* positionedPdfTextOperands(streamText) {
  let previous;
  let endOfObject = 0;
  let leading = 0;
  for (const object of streamText.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    // A font switch may start another text object on the same baseline.
    // Intervening graphics operators can change the coordinate system.
    let breakLine = Boolean(streamText.slice(endOfObject, object.index).trim());
    endOfObject = object.index + object[0].length;
    let a = 1, b = 0, c = 0, d = 1, x = 0, y = 0;
    for (const [, operand, show, coordinates, move, nextLine] of object[1].matchAll(pdfTextTokens)) {
      if (nextLine || show === "'" || show === '"') {
        x -= leading * c;
        y -= leading * d;
        breakLine = true;
      }
      if (operand !== undefined) {
        if (previous && (breakLine || differentPdfBaseline(previous, a, b, x, y))) yield null;
        yield operand;
        previous = { a, b, x, y };
        breakLine = false;
        continue;
      }
      if (!move) continue;
      const values = coordinates.split(/\s+/u).map(Number);
      if (move === 'Tm' && values.length === 6) {
        [a, b, c, d, x, y] = values;
      } else if ((move === 'Td' || move === 'TD') && values.length === 2) {
        const [tx, ty] = values;
        x += tx * a + ty * c;
        y += tx * b + ty * d;
        if (move === 'TD') leading = -ty;
      } else if (move === 'TL' && values.length === 1) {
        [leading] = values;
      }
    }
  }
}
