// Past een bewaarde themakeuze toe vóór de eerste weergave, zodat de pagina niet even in het
// verkeerde thema oplicht. Houd de sleutel gelijk aan src/theme.ts.
//
// Een los bestand in plaats van een inline <script>: de Content-Security-Policy van de server
// (script-src 'self') staat inline code niet toe. index.html laadt dit bestand gewoon (geen
// module, geen defer/async), zodat het klaar is vóór de eerste weergave.
(function () {
  try {
    var theme = localStorage.getItem('nondumscio:theme');
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.dataset.theme = theme;
    }
  } catch {
    /* opslag niet beschikbaar: het systeemthema geldt */
  }
})();
