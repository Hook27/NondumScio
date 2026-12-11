import type { CaptionBlock } from './caption';

/**
 * De bouwstenen van de knipper. Alle maten zijn bronpixels van de screenshot.
 */

/** Een kader: een stuk van de screenshot dat meedoet. De volgorde van de lijst is de plakvolgorde. */
export type Box = { id: number; x: number; y: number; w: number; h: number };

/**
 * Een knip: waar een kolom ophoudt en de volgende begint. Hij hoort bij een kader (`b` = de id van
 * dat kader) en staat op een absolute hoogte in de bron (`sy`), zodat hij meeschuift als het kader
 * verplaatst wordt.
 */
export type Cut = { id: number; b: number; sy: number };

/** Leest een rechthoek uit de screenshot als RGBA-waarden (4 per pixel, rij na rij). */
export type PixelSource = (x: number, y: number, w: number, h: number) => Uint8ClampedArray;

/** Eén afbeelding met alle kolommen, of meerdere afbeeldingen met elk een vast aantal kolommen. */
export type OutputMode = 'one' | 'many';

/** PDF: één PDF met een A4-pagina per afbeelding (het beeld gaat er als PNG in). */
export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'pdf';

/** De keuzes voor de indeling en de uitvoer. */
export type ClipOptions = {
  /** De gewenste verhouding breedte : hoogte, bijvoorbeeld 1,4142 voor A4 liggend. */
  ratio: number;
  /** Het aantal kolommen zelf uitrekenen uit de verhouding. */
  colsAuto: boolean;
  cols: number;
  mode: OutputMode;
  /** Bij meerdere afbeeldingen: kolommen per afbeelding. */
  perImg: number;
  /** Witruimte tussen de kolommen, rondom en tussen de kaders (bronpixels). */
  gapCol: number;
  margin: number;
  gapBox: number;
  /** Knippen op een witregel zetten (nooit door een tekstregel of foto). */
  snap: boolean;
  /** Lege rijen boven- en onderaan elke kolom weghalen. */
  trimTop: boolean;
  /** Een net getrokken kader meteen bijsnijden tot de inhoud (alleen een voorkeur, niet in een project). */
  autoTrim: boolean;
  /** Precies de gewenste verhouding, aangevuld met wit. */
  exactRatio: boolean;
  /** Een bronvermelding onder de afbeelding, en of de naam van de screenshot erin staat. */
  caption: boolean;
  captionFileName: boolean;
  format: ImageFormat;
  /** Bij PDF: de tekst herkennen (OCR) en als onzichtbare laag over het beeld zetten. */
  ocr: boolean;
  /** Kwaliteit voor JPEG en WebP, in procenten. */
  quality: number;
  /** De schaal van de uitvoer: 1 = 100 %. */
  scale: number;
};

/** Een kader in de strook: van `s0` tot `s1` (strookpixels). */
export type Segment = { b: Box; s0: number; s1: number };

/**
 * De "strook": alle kaders onder elkaar, in lijstvolgorde, met witruimte ertussen. De
 * horizontale plaats van elk kader blijft ten opzichte van de andere behouden.
 */
export type Strip = {
  minX: number;
  /** Breedte: van de meest linkse tot de meest rechtse rand van alle kaders. */
  W: number;
  H: number;
  segs: Segment[];
  /** Per rij van de strook: 1 = witregel (leeg), 0 = er staat iets. */
  blank: Uint8Array;
  /** Waar het ene kader overgaat in het volgende (strookpixels). */
  seams: number[];
};

/** Een kolom: het stuk van de strook van `a` tot `b`. */
export type Column = { a: number; b: number };

/** Eén afbeelding van de uitvoer: welke kolommen erin staan en hoe groot hij is. */
export type OutputImage = {
  cols: Column[];
  w: number;
  h: number;
  /** De hoogte van de langste kolom (over alle afbeeldingen). */
  ch: number;
  /** Hoe ver de inhoud naar rechts staat (bij een exacte verhouding die smaller is dan de inhoud). */
  ox: number;
  /** De bronvermelding, of null. */
  cap: CaptionBlock | null;
  /** De bovenkant van het gebied van de bronvermelding. */
  capY: number;
};

export type Layout = {
  strip: Strip;
  cols: Column[];
  imgs: OutputImage[];
  /** Witruimte tussen de kolommen en rondom. */
  g: number;
  m: number;
};
