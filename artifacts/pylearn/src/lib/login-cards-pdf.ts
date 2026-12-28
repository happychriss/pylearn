import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { t } from '@/lib/i18n';

export interface LoginCard {
  displayName: string;
  pin: string;
}

// A4 in points
const PAGE = { width: 595.28, height: 841.89 };

const COLUMNS = 3;
const ROWS = 5;
const CARD = { width: 175, height: 155 };
const CARD_MARGIN = {
  x: (PAGE.width - COLUMNS * CARD.width) / 2,
  y: (PAGE.height - ROWS * CARD.height) / 2,
};

const LIST = { margin: 50, rowHeight: 27, rowsPerPage: 24 };

const INK = rgb(0.1, 0.12, 0.18);
const MUTED = rgb(0.4, 0.43, 0.5);
const LINE = rgb(0.65, 0.67, 0.72);
const TEAL = rgb(0.12, 0.54, 0.58); // --primary in index.css
const TINT = rgb(0.9, 0.96, 0.97);

// A turtle, like the one the students draw with. Outlines only: saves ink and works in black and white.
const TURTLE = {
  shell: 'M6 18 A13 12 0 0 1 32 18 Z',
  lines: [
    'M13 18 L16 11 L22 11 L25 18 M16 11 L14 7.5 M22 11 L24 7.5',
    'M32 17 Q36 18 36.5 14.5 A3.8 3.8 0 1 0 30.6 12.5',
    'M9.5 18 V22 Q12 24 14.5 22 V18 M23.5 18 V22 Q26 24 28.5 22 V18',
    'M6 18 L2.5 20',
  ],
  eye: { x: 35.2, y: 10.6 },
};

function drawTurtle(page: PDFPage, x: number, y: number) {
  const stroke = { x, y, borderColor: TEAL, borderWidth: 1.3 };
  page.drawSvgPath(TURTLE.shell, { ...stroke, color: TINT });
  for (const path of TURTLE.lines) page.drawSvgPath(path, stroke);
  page.drawCircle({ x: x + TURTLE.eye.x, y: y - TURTLE.eye.y, size: 0.9, color: INK });
}

/** SVG path of a rounded rectangle; pdf-lib has no built-in one. */
function roundedRect(w: number, h: number, r: number): string {
  return `M${r} 0 H${w - r} Q${w} 0 ${w} ${r} V${h - r} Q${w} ${h} ${w - r} ${h} H${r} Q0 ${h} 0 ${h - r} V${r} Q0 0 ${r} 0 Z`;
}

/** The built-in PDF fonts only know Western European characters; others (emoji) would throw. */
function printable(text: string, font: PDFFont): string {
  const known = new Set(font.getCharacterSet());
  return [...text.normalize('NFC')].map(c => (known.has(c.codePointAt(0)!) ? c : '?')).join('');
}

function drawFitted(
  page: PDFPage, text: string, font: PDFFont,
  { x, y, size, maxWidth }: { x: number; y: number; size: number; maxWidth: number },
) {
  let safe = printable(text, font);
  let fitted = size;
  while (fitted > 7 && font.widthOfTextAtSize(safe, fitted) > maxWidth) fitted -= 0.5;
  while (safe.length > 1 && font.widthOfTextAtSize(safe, fitted) > maxWidth) safe = safe.slice(0, -1);
  page.drawText(safe, { x, y, size: fitted, font, color: INK });
}

/** Login cards to cut out (15 per page), followed by the teacher's list with an empty column for real names. */
export async function createLoginCardsPdf(title: string, address: string, cards: LoginCard[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const mono = await pdf.embedFont(StandardFonts.CourierBold);

  const perPage = COLUMNS * ROWS;
  for (let start = 0; start < cards.length; start += perPage) {
    const page = pdf.addPage([PAGE.width, PAGE.height]);
    cards.slice(start, start + perPage).forEach((card, i) => {
      const left = CARD_MARGIN.x + (i % COLUMNS) * CARD.width;
      const top = PAGE.height - CARD_MARGIN.y - Math.floor(i / COLUMNS) * CARD.height;
      const x = left + 18;
      const maxWidth = CARD.width - 36;
      const label = (text: string, y: number) => page.drawText(text, { x, y, size: 8, font: regular, color: MUTED });

      // Dashed line to cut along, solid frame as the card's own border
      page.drawRectangle({
        x: left, y: top - CARD.height, width: CARD.width, height: CARD.height,
        borderColor: LINE, borderWidth: 0.6, borderDashArray: [4, 3],
      });
      page.drawSvgPath(roundedRect(CARD.width - 14, CARD.height - 14, 10), {
        x: left + 7, y: top - 7, borderColor: TEAL, borderWidth: 1.4,
      });

      page.drawText('PyLearn', { x, y: top - 30, size: 16, font: bold, color: TEAL });
      drawTurtle(page, left + CARD.width - 58, top - 12);
      drawFitted(page, address, bold, { x, y: top - 46, size: 11, maxWidth });

      label(t('admin.cards_name'), top - 65);
      drawFitted(page, card.displayName, bold, { x, y: top - 86, size: 22, maxWidth });

      // One box per digit, like the input on the login page
      label(t('admin.cards_pin'), top - 104);
      const gap = 3;
      const box = { width: (maxWidth - gap * (card.pin.length - 1)) / card.pin.length, height: 26 };
      [...card.pin].forEach((digit, d) => {
        const boxX = x + d * (box.width + gap);
        page.drawSvgPath(roundedRect(box.width, box.height, 4), { x: boxX, y: top - 110, borderColor: TEAL, borderWidth: 1 });
        page.drawText(digit, {
          x: boxX + (box.width - bold.widthOfTextAtSize(digit, 17)) / 2, y: top - 129, size: 17, font: bold, color: INK,
        });
      });
    });
  }

  const columns = [LIST.margin, LIST.margin + 160, LIST.margin + 250, PAGE.width - LIST.margin];
  for (let start = 0; start < cards.length; start += LIST.rowsPerPage) {
    const page = pdf.addPage([PAGE.width, PAGE.height]);
    let y = PAGE.height - 65;
    drawFitted(page, `${t('admin.cards_list_title')}: ${title}`, bold, { x: LIST.margin, y, size: 17, maxWidth: PAGE.width - 2 * LIST.margin });
    y -= 20;
    page.drawText(t('admin.cards_list_note'), { x: LIST.margin, y, size: 9.5, font: regular, color: MUTED });
    y -= 34;

    [t('admin.cards_list_account'), t('admin.cards_list_pin'), t('admin.cards_list_real_name')].forEach((text, i) =>
      page.drawText(text, { x: columns[i] + 6, y, size: 10, font: bold, color: INK }));
    y -= 8;

    const rows = cards.slice(start, start + LIST.rowsPerPage);
    const top = y;
    rows.forEach((card, i) => {
      const base = top - i * LIST.rowHeight - 18;
      drawFitted(page, card.displayName, regular, { x: columns[0] + 6, y: base, size: 11.5, maxWidth: 148 });
      page.drawText(card.pin, { x: columns[1] + 6, y: base, size: 12, font: mono, color: INK });
    });
    const bottom = top - rows.length * LIST.rowHeight;
    for (let i = 0; i <= rows.length; i++) {
      const lineY = top - i * LIST.rowHeight;
      page.drawLine({ start: { x: columns[0], y: lineY }, end: { x: columns[3], y: lineY }, thickness: 0.6, color: LINE });
    }
    for (const x of columns) {
      page.drawLine({ start: { x, y: top }, end: { x, y: bottom }, thickness: 0.6, color: LINE });
    }
  }

  return pdf.save();
}
