import { configure } from '@testing-library/preact/pure';

/**
 * Wordt vóór elk testbestand geladen (zie `vite.config.ts`). Op een drukke machine, of als pdf-lib
 * of pdf.js voor het eerst lazy laadt, duurt iets in beeld komen soms langer dan de standaard 1 s
 * van `waitFor`/`findBy`. Wachten stopt zodra het er is; een geslaagde test wordt dus niet trager.
 * (De `pure`-variant registreert zelf niets; tests zonder nagebootste browser merken er niets van.)
 */
configure({ asyncUtilTimeout: 5_000 });

/**
 * Sinds jsdom 31.2.0 bestaat `setPointerCapture` echt, en zoals in de specificatie geeft hij een
 * `NotFoundError` als er geen actieve pointer met dat id is. Een `fireEvent.pointerDown` in een test
 * maakt nooit een actieve pointer aan, dus elke sleeptest liep daarop stuk. In een echte browser is
 * er bij `pointerdown` altijd een actieve pointer; de app zelf heeft er geen last van. Hier doen de
 * drie functies daarom niets, zoals vóór jsdom 31.2.0 (toen ontbraken ze en sloeg `?.` ze over).
 * Alleen in de nagebootste browser; tests in Node hebben geen `Element`.
 */
if (typeof Element !== 'undefined') {
  Object.assign(Element.prototype, {
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
  });
}
