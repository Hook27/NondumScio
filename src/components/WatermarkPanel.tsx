import {
  watermarkLabel,
  watermarkProblem,
  type Watermark,
  type WatermarkColor,
  type WatermarkStrength,
} from '../annotations/watermark';
import { useI18n } from '../i18n/LanguageContext';
import { format, plural } from '../i18n/format';

const COLOR_IDS: readonly WatermarkColor[] = ['gray', 'red'];
const STRENGTH_IDS: readonly WatermarkStrength[] = ['light', 'normal', 'strong'];

/**
 * Het watermerk bij Bewerken: aan of uit, de tekst (of een voorbeeld), kleur, sterkte en op welke
 * pagina's. Klopt er iets niet (geen tekst, verkeerde paginanummers), dan staat dat er in rood
 * bij en komt er geen watermerk: liever geen dan een op de verkeerde pagina's.
 */
export function WatermarkPanel({
  watermark,
  pageCount,
  onChange,
}: {
  watermark: Watermark;
  pageCount: number;
  onChange: (change: Partial<Watermark>) => void;
}) {
  const { t } = useI18n();
  const w = t.edit.watermark;
  const label = watermarkLabel(watermark.text);
  const problem = watermarkProblem(watermark, pageCount);

  const problemText = () => {
    if (!problem) return '';
    if (problem.code === 'noText') return w.noText;
    if (problem.code === 'empty') return w.emptyRange;
    if (problem.code === 'invalid')
      return format(t.merge.rangeErrors.invalid, { part: problem.part });
    return format(plural(pageCount, t.split.outOfRangeOne, t.split.outOfRangeOther), {
      page: problem.page,
    });
  };
  const textProblem = problem?.code === 'noText';
  const rangeProblem = problem !== null && !textProblem;

  return (
    <fieldset class="split-method annotate__options watermark">
      <legend class="split-method__legend">{w.title}</legend>
      <label class="split-method__option">
        <input
          type="checkbox"
          checked={watermark.on}
          onChange={(event) => {
            const on = event.currentTarget.checked;
            // Zonder tekst begint het met het eerste voorbeeld (CONCEPT).
            onChange(on && label === '' ? { on, text: w.presetList[0]! } : { on });
          }}
        />
        {w.on}
      </label>
      {watermark.on && (
        <>
          <div class="split-method__field">
            <label for="watermark-text">{w.text}</label>
            <input
              id="watermark-text"
              class="split-method__prefix"
              type="text"
              autocomplete="off"
              maxLength={60}
              value={watermark.text}
              aria-invalid={textProblem}
              aria-describedby={textProblem ? 'watermark-error' : undefined}
              onInput={(event) => onChange({ text: event.currentTarget.value })}
            />
          </div>
          <div class="split-method__field watermark__presets" role="group" aria-label={w.presets}>
            {w.presetList.map((preset) => (
              <button
                key={preset}
                type="button"
                class="button button--secondary watermark__preset"
                aria-pressed={label === preset}
                onClick={() => onChange({ text: preset })}
              >
                {preset}
              </button>
            ))}
          </div>
          <div class="split-method__field" role="radiogroup" aria-labelledby="watermark-color">
            <span id="watermark-color">{w.color}:</span>
            {COLOR_IDS.map((id) => (
              <label key={id} class="split-method__check">
                <input
                  type="radio"
                  name="watermark-color"
                  checked={watermark.color === id}
                  onChange={() => onChange({ color: id })}
                />
                {w.colors[id]}
              </label>
            ))}
          </div>
          <div class="split-method__field" role="radiogroup" aria-labelledby="watermark-strength">
            <span id="watermark-strength">{w.strength}:</span>
            {STRENGTH_IDS.map((id) => (
              <label key={id} class="split-method__check">
                <input
                  type="radio"
                  name="watermark-strength"
                  checked={watermark.strength === id}
                  onChange={() => onChange({ strength: id })}
                />
                {w.strengths[id]}
              </label>
            ))}
          </div>
          <div class="split-method__field" role="radiogroup" aria-labelledby="watermark-pages">
            <span id="watermark-pages">{w.pages}:</span>
            <label class="split-method__check">
              <input
                type="radio"
                name="watermark-scope"
                checked={watermark.scope === 'all'}
                onChange={() => onChange({ scope: 'all' })}
              />
              {w.all}
            </label>
            <label class="split-method__check">
              <input
                type="radio"
                name="watermark-scope"
                checked={watermark.scope === 'range'}
                onChange={() => onChange({ scope: 'range' })}
              />
              {w.range}
            </label>
            <input
              class="merge-range__input split-method__ranges"
              type="text"
              autocomplete="off"
              spellcheck={false}
              placeholder="1-3, 5"
              aria-label={w.rangeLabel}
              value={watermark.range}
              disabled={watermark.scope !== 'range'}
              aria-invalid={rangeProblem}
              aria-describedby={rangeProblem ? 'watermark-error' : undefined}
              onInput={(event) => onChange({ range: event.currentTarget.value })}
            />
          </div>
          {problem && (
            <p id="watermark-error" class="merge-range__error" role="alert">
              {problemText()} {w.notApplied}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}
