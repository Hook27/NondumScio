import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Het live voorbeeld van een PR wordt gebouwd met schrijfrechten op de repo (zie
 * .github/workflows/deploy.yml). Een PR van Dependabot hoort dat niet te krijgen. De voorwaarde
 * moet daarom naar de maker van de PR kijken, en niet naar `github.actor`: dat is degene die de
 * run start, en wie een Dependabot-PR bijwerkt of de run opnieuw start, is zelf de actor.
 */
const workflow = readFileSync('.github/workflows/deploy.yml', 'utf-8');

/** De tekst van een taak (`preview`, `deploy`), tot de volgende taak. */
function jobText(text: string, name: string): string {
  return (
    new RegExp(`\\n {2}${name}:\\n([\\s\\S]*?)\\n {2}\\w[\\w-]*:\\n`).exec(
      `${text}\n  einde:\n`,
    )?.[1] ?? ''
  );
}

/** De voorwaarde (`if:`) van de taak `preview`, tot de volgende sleutel van die taak. */
function previewCondition(text: string): string {
  return /\n? {4}if: >-\n((?: {6}.*\n?)+)/.exec(jobText(text, 'preview'))?.[1] ?? '';
}

/** De tekst zonder opmerkingen (`# …`), om alleen naar de werking te kijken. */
const withoutComments = (text: string) => text.replace(/^[ \t]*#.*$/gm, '').replace(/ #.*$/gm, '');

/** De sleutels onder `with:` van de stap die `action` gebruikt, zonder opmerkingen. */
function stepInputs(job: string, action: string): Record<string, string> {
  const step = new RegExp(`- uses: ${action}@[0-9a-f]+\\n {8}with:\\n((?: {10}.*\\n?)+)`).exec(
    job,
  )?.[1];
  const inputs: Record<string, string> = {};
  for (const line of step?.split('\n') ?? []) {
    const match = /^ {10}([\w-]+): (.*)$/.exec(line);
    if (match) inputs[match[1]!] = match[2]!;
  }
  return inputs;
}

describe('voorbeeld van een PR', () => {
  const condition = previewCondition(workflow);

  it('heeft een voorwaarde', () => {
    expect(condition).toContain("github.event_name == 'pull_request'");
  });

  it('slaat een PR van Dependabot over op de maker van de PR, niet op wie de run start', () => {
    expect(condition).toContain("github.event.pull_request.user.login != 'dependabot[bot]'");
    expect(condition).not.toContain('github.actor');
  });

  it('alleen voor PR’s uit deze repo (een fork krijgt geen schrijfrechten)', () => {
    expect(condition).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository',
    );
  });
});

/**
 * Wat op `site` staat, staat binnen 2 minuten live op pdf.nondumsc.io. Daarom schrijft alleen de
 * uitrol op main daarheen, met de deploy key uit de omgeving `productie`; de voorbeelden (gebouwd
 * uit de code van een PR) gaan naar gh-previews, op een eigen adres. Bewust niet `gh-pages`: een
 * branch met die naam zet GitHub Pages bij elke push weer aan (dan staat de site ook op github.io).
 */
describe('productiebranch site afgeschermd', () => {
  const preview = jobText(workflow, 'preview');
  const deploy = jobText(workflow, 'deploy');
  const previewAction = stepInputs(preview, 'rossjrw/pr-preview-action');
  const deployAction = stepInputs(deploy, 'JamesIves/github-pages-deploy-action');

  /**
   * Noemt de tekst (zonder opmerkingen) de branch `name`? Alleen als los woord, dus niet in
   * `website`, `site-x` of `SITE_URL`; wel in `branch: site` of `refs/heads/site`.
   */
  const namesBranch = (text: string, name: string) =>
    new RegExp(`(?<![\\w.-])${name}(?![\\w.-])`).test(withoutComments(text));

  it('de voorbeelden gaan naar gh-previews, op preview.nondumsc.io', () => {
    expect(previewAction['preview-branch']).toBe('gh-previews');
    expect(previewAction['pages-base-url']).toBe('preview.nondumsc.io');
    expect(previewAction['umbrella-dir']).toBe('pr-preview');
  });

  it('de voorbeeld-job laat het token niet in de git-config staan', () => {
    expect(preview).toMatch(
      /- uses: actions\/checkout@v\d+\n {8}with:\n(?: {10}#.*\n)* {10}persist-credentials: false\n/,
    );
  });

  it('alleen de uitrol op main pusht naar site, via de deploy key in de omgeving productie', () => {
    expect(deploy).toMatch(/\n {4}environment: productie\n/);
    expect(deployAction.branch).toBe('site');
    expect(deployAction['ssh-key']).toBe('${{ secrets.DEPLOY_KEY }}');
    // Niets uitsluiten: site bevat alleen de echte site.
    expect(deployAction['clean-exclude']).toBeUndefined();
  });

  it('de voorbeelden schrijven niet naar de productiebranch (site, en ook niet naar gh-pages)', () => {
    expect(namesBranch(preview, 'site')).toBe(false);
    expect(namesBranch(preview, 'gh-pages')).toBe(false);
  });

  it('nergens meer gh-pages in de werking van de workflow', () => {
    expect(namesBranch(workflow, 'gh-pages')).toBe(false);
  });

  it('het opruimen van restanten werkt op gh-previews en slaat over als die nog niet bestaat', () => {
    const step =
      /- name: Restanten van gesloten voorbeelden opruimen\n([\s\S]*)$/.exec(deploy)?.[1] ?? '';
    expect(step).toContain('git ls-remote --exit-code --heads origin gh-previews');
    expect(step).toContain('pr-preview');
    expect(step).toContain('git push origin gh-previews');
    expect(namesBranch(step, 'site')).toBe(false);
    expect(namesBranch(step, 'gh-pages')).toBe(false);
  });
});
