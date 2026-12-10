/**
 * The Components panel: the bundled catalogue (`src/catalogue`, loaded
 * when the panel opens) and, where there is a site, its published
 * community components, searched and grouped by category; a component's
 * card with its standard; and its configure view: its configuration
 * (Size), its public parameters, and how a component derived into a part
 * meets the part's bodies. Selecting a component reads its document from
 * the bundle or downloads it from the site; either must be a version-2
 * document the reader accepts. Insert embeds it in the library, recording
 * where it came from and its version, and places it: as an instance in the
 * shown assembly, or derived into the active part, bringing in the bodies
 * the component shows, or for a cut the ones it hides (`insertBodies.ts`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Search, Star, X } from 'lucide-react';
import type { ComponentSummary } from '@tweakcad/api-types';
import { getComponentBySlug, getComponentDocument, listComponents } from '@tweakcad/api-client';
import { loadDocument, type Doc } from '@tweakcad/editor';
import { getApiClient } from '../../api/client.ts';
import { getSaasState, isSaasAvailable } from '../../storage/saasState.ts';
import type { CatalogueEntry } from '../../catalogue';
import { consoleLog } from '../console';
import type { AppServices } from '../services';
import { useSlice } from '../hooks';
import { candidateOf, commitSolved } from './commit';
import { activePartOf, shownAssembly } from './focus';
import { chooseInsertedBodies, insertedDerive } from './insertBodies';
import {
  chooseRow,
  embedDocument,
  insertComponentCommands,
  insertOverrides,
  newInsertForm,
  type DeriveOperation,
  type InsertForm,
} from './library';
import { T } from '../theme/tokens';
import { hiddenBodiesBefore } from '../modeling/hiddenBodies';

/** What the configure view shows of a component, from the bundle or the site. */
export interface ComponentAbout {
  name: string;
  description: string;
  standard: string | null;
  thumbnailUrl: string | null;
  installHint: string | null;
}

/** A card in the list: a bundled part, or a site's community component with its owner and likes. */
export type ComponentItem = { from: 'bundled'; entry: CatalogueEntry } | { from: 'site'; summary: ComponentSummary };

type View =
  | { kind: 'browse' }
  | {
      kind: 'configure';
      about: ComponentAbout;
      catalogue: { id: string; version: string };
      source: Doc;
      form: InsertForm;
    }
  | { kind: 'inserted'; name: string; into: 'part' | 'assembly' };

/** The heading the site's components are listed under, after the bundled categories. */
const COMMUNITY = 'Community';

const itemKey = (item: ComponentItem): string =>
  item.from === 'bundled' ? `bundled:${item.entry.slug}` : `site:${item.summary.id}`;

export function ComponentsPanel({ services, onClose }: { services: AppServices; onClose: () => void }) {
  const [view, setView] = useState<View>({ kind: 'browse' });
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [bundled, setBundled] = useState<CatalogueEntry[] | null>(null);
  const [community, setCommunity] = useState<ComponentSummary[]>([]);
  const [communityError, setCommunityError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const focus = useSlice(services.app, (s) => s.focus);
  const target = useMemo(() => {
    const doc = services.editor.document;
    const assembly = shownAssembly(doc, focus);
    const part = activePartOf(doc, focus);
    return assembly !== null ? { assembly } : part ? { part } : null;
  }, [services, focus]);

  useEffect(() => {
    const handle = window.setTimeout(() => setSearch(searchInput.trim()), 200);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  // The bundled parts matching the search, from the catalogue's chunk.
  useEffect(() => {
    let live = true;
    void import('../../catalogue').then((c) => {
      if (live) setBundled(c.searchCatalogue(search));
    });
    return () => {
      live = false;
    };
  }, [search]);

  // The site's community components matching the search, where there is a site.
  const request = useRef(0);
  useEffect(() => {
    const id = ++request.current;
    if (!isSaasAvailable(getSaasState())) return;
    void listComponents(getApiClient(), { limit: 48, ...(search ? { search } : {}) }).then((res) => {
      if (id !== request.current) return;
      if (res.ok) {
        setCommunity(res.value.items);
        setCommunityError(null);
      } else setCommunityError(res.error.message || 'The community components could not be loaded');
    });
  }, [search]);

  const groups = useMemo(() => {
    const map = new Map<string, ComponentItem[]>();
    for (const entry of bundled ?? []) {
      map.set(entry.category, [...(map.get(entry.category) ?? []), { from: 'bundled', entry }]);
    }
    const own = [...map.entries()]
      .map(([name, items]) => ({ name, items }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const site = community.map((summary): ComponentItem => ({ from: 'site', summary }));
    return site.length > 0 ? [...own, { name: COMMUNITY, items: site }] : own;
  }, [bundled, community]);

  const open = useCallback((about: ComponentAbout, catalogue: { id: string; version: string }, text: string) => {
    const loaded = loadDocument(text);
    if (!loaded.ok) return setError(`"${about.name}" could not be read: ${loaded.message}`);
    for (const w of loaded.warnings) consoleLog('warn', `${about.name}: ${w.message}`, 'components');
    setView({ kind: 'configure', about, catalogue, source: loaded.document, form: newInsertForm(loaded.document) });
  }, []);

  const select = useCallback(
    async (item: ComponentItem) => {
      setError(null);
      setLoading(true);
      if (item.from === 'bundled') {
        const { entry } = item;
        const { catalogueDocument } = await import('../../catalogue');
        const read = await catalogueDocument(entry.slug);
        setLoading(false);
        if (!read) return setError(`"${entry.name}" is not in the catalogue`);
        const { name, description, standard, thumbnailUrl, installHint } = entry;
        return open(
          { name, description, standard, thumbnailUrl, installHint },
          { id: entry.slug, version: read.version },
          read.text,
        );
      }
      const client = getApiClient();
      const slug = item.summary.slug;
      const [detail, document] = await Promise.all([
        getComponentBySlug(client, slug),
        getComponentDocument(client, slug),
      ]);
      setLoading(false);
      if (!detail.ok) return setError(detail.error.message || 'The component could not be loaded');
      if (!document.ok) return setError(document.error.message || 'The component could not be downloaded');
      const d = detail.value;
      open(
        {
          name: d.name,
          description: d.description ?? '',
          standard: d.standard,
          thumbnailUrl: d.thumbnailUrl,
          installHint: d.manifest.installHint ?? null,
        },
        { id: d.slug, version: d.updatedAt },
        JSON.stringify(document.value),
      );
    },
    [open],
  );

  const insert = useCallback(async () => {
    if (view.kind !== 'configure' || !target) return;
    const { editor } = services;
    const embedded = embedDocument(view.source, view.about.name, editor.newId('lib'), {
      catalogue: { ...view.catalogue, policy: 'pinned' },
    });
    const leftOut =
      'part' in target && view.form.operation !== 'new'
        ? await hiddenBodiesBefore(services, { part: target.part, feature: '' })
        : [];
    const commands = insertComponentCommands(
      editor,
      embedded,
      target,
      insertOverrides(view.form),
      view.form.operation,
      leftOut,
    );
    const checked = candidateOf(editor.document, commands);
    if (!checked.ok) return setError(checked.message);
    const label = `Insert ${view.about.name}`;
    const written = await commitSolved(services, label, commands);
    if (!written.ok) return setError(written.message);
    const derive = insertedDerive(commands);
    if ('part' in target && derive)
      await chooseInsertedBodies(services, target.part, derive, view.form.operation, label);
    consoleLog('success', `Inserted component: ${view.about.name}`, 'components');
    setView({ kind: 'inserted', name: view.about.name, into: 'assembly' in target ? 'assembly' : 'part' });
  }, [view, target, services]);

  useEffect(() => {
    if (view.kind !== 'inserted') return;
    const handle = window.setTimeout(() => setView({ kind: 'browse' }), 1800);
    return () => window.clearTimeout(handle);
  }, [view]);

  return (
    <div style={styles.panel} data-testid="components-panel">
      <div style={styles.header}>
        <span>Components</span>
        <button
          type="button"
          style={styles.closeBtn}
          onClick={onClose}
          title="Close Components panel (Ctrl+I)"
          aria-label="Close Components panel"
        >
          <X size={12} />
        </button>
      </div>
      {view.kind === 'browse' && (
        <div style={styles.content}>
          <div style={styles.searchRow}>
            <Search size={12} style={styles.searchIcon} />
            <input
              type="search"
              placeholder="Search components..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              style={styles.searchInput}
              aria-label="Search components"
            />
          </div>
          {error && <div style={styles.error}>{error}</div>}
          {(bundled === null || loading) && <div style={styles.empty}>Loading...</div>}
          {bundled !== null && groups.length === 0 && <div style={styles.empty}>No components match this search.</div>}
          {groups.map((group) => {
            const shut = collapsed.has(group.name);
            return (
              <section key={group.name} style={styles.group}>
                <button
                  type="button"
                  style={styles.groupHeader}
                  aria-expanded={!shut}
                  onClick={() =>
                    setCollapsed((prev) => {
                      const next = new Set(prev);
                      if (next.has(group.name)) next.delete(group.name);
                      else next.add(group.name);
                      return next;
                    })
                  }
                >
                  {shut ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  <span style={styles.groupName}>{group.name}</span>
                  <span style={styles.groupCount}>{group.items.length}</span>
                </button>
                {!shut && (
                  <div style={styles.cardGrid}>
                    {group.items.map((item) => (
                      <ComponentCard key={itemKey(item)} item={item} onClick={() => void select(item)} />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          {communityError && <div style={styles.error}>{communityError}</div>}
        </div>
      )}
      {view.kind === 'configure' && (
        <ConfigureView
          about={view.about}
          form={view.form}
          target={target ? ('assembly' in target ? 'assembly' : 'part') : null}
          error={error}
          onChange={(form) => setView({ ...view, form })}
          onBack={() => setView({ kind: 'browse' })}
          onInsert={() => void insert()}
        />
      )}
      {view.kind === 'inserted' && (
        <div style={styles.content}>
          <div style={styles.insertedBox} role="status" aria-live="polite">
            <strong style={styles.insertedTitle}>Inserted!</strong>
            <span style={styles.insertedDetail}>
              {view.name} dropped into your {view.into}.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A catalogue card: thumbnail, name with the component's standard (an ISO
 * number); a community component adds its owner and likes.
 */
export function ComponentCard({ item, onClick }: { item: ComponentItem; onClick: () => void }) {
  const card =
    item.from === 'bundled'
      ? {
          slug: item.entry.slug,
          name: item.entry.name,
          standard: item.entry.standard,
          thumbnailUrl: item.entry.thumbnailUrl,
        }
      : {
          slug: item.summary.slug,
          name: item.summary.name,
          standard: item.summary.standard,
          thumbnailUrl: item.summary.thumbnailUrl,
        };
  return (
    <button
      type="button"
      onClick={onClick}
      style={styles.card}
      aria-label={`Open ${card.name}`}
      title={item.from === 'bundled' ? item.entry.description : undefined}
      data-testid={`component-card-${card.slug}`}
    >
      <div style={styles.thumbnail}>
        {card.thumbnailUrl ? (
          <img src={card.thumbnailUrl} alt="" style={styles.thumbnailImg} draggable={false} />
        ) : (
          <span style={styles.placeholder}>Component</span>
        )}
      </div>
      <div style={styles.cardBody}>
        <span style={styles.cardTitleRow}>
          <span style={styles.cardName} title={card.name}>
            {card.name}
          </span>
          {card.standard && <span style={styles.standardChip}>{card.standard}</span>}
        </span>
        {item.from === 'site' && (
          <span style={styles.cardMeta}>
            <span style={styles.cardOwner}>{item.summary.ownerDisplayName ?? item.summary.ownerUsername}</span>
            <Star size={10} fill="currentColor" strokeWidth={0} />
            {item.summary.likeCount}
          </span>
        )}
      </div>
    </button>
  );
}

const OPERATIONS: { id: DeriveOperation; label: string }[] = [
  { id: 'new', label: 'New body' },
  { id: 'cut', label: 'Cut from existing bodies' },
  { id: 'join', label: 'Join with existing bodies' },
];

const unquoted = (text: string): string => /^\s*"(.*)"\s*$/.exec(text)?.[1] ?? text;

/**
 * A component's configure view: its header with the standard, preview,
 * description and install hint, a Size select per configuration it lets a host choose, a
 * field per public parameter (a choice's options as a select, the unit
 * beside a number, the description as its label), and, when it goes into
 * a part, how it meets the part's bodies. `target` is where Insert puts it,
 * or null when nothing can take it.
 */
export function ConfigureView({
  about,
  form,
  target,
  error,
  onChange,
  onBack,
  onInsert,
}: {
  about: ComponentAbout;
  form: InsertForm;
  target: 'part' | 'assembly' | null;
  error: string | null;
  onChange: (form: InsertForm) => void;
  onBack: () => void;
  onInsert: () => void;
}) {
  return (
    <div style={styles.content}>
      <div style={styles.configHeader}>
        <button type="button" style={styles.backBtn} onClick={onBack} aria-label="Back to component browser">
          <ArrowLeft size={14} />
        </button>
        <span style={styles.configName}>{about.name}</span>
        {about.standard && <span style={styles.standardChip}>{about.standard}</span>}
      </div>
      <div style={styles.previewBox}>
        {about.thumbnailUrl ? (
          <img src={about.thumbnailUrl} alt="" style={styles.previewImg} draggable={false} />
        ) : (
          <span style={styles.placeholder}>Preview</span>
        )}
      </div>
      {about.description && <p style={styles.description}>{about.description}</p>}
      {about.installHint && <p style={styles.hint}>{about.installHint}</p>}
      {form.configurations.map((c) => (
        <label key={c.input.id} style={styles.paramRow}>
          <span style={styles.paramLabel} title={c.input.name}>
            {form.configurations.length === 1 ? 'Size' : c.input.description || c.input.name}
          </span>
          <select
            value={form.rows[c.input.id] ?? c.own ?? ''}
            onChange={(e) => onChange(chooseRow(form, c.input.id, e.target.value))}
            style={styles.selectInput}
            data-testid="components-configuration-select"
            aria-label="Component configuration"
          >
            {c.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
      ))}
      <div style={styles.paramList}>
        {form.params.length === 0 ? (
          <p style={styles.hint}>This component has no adjustable parameters.</p>
        ) : (
          form.params.map((p) => {
            const value = form.values[p.id] ?? '';
            const set = (text: string) => onChange({ ...form, values: { ...form.values, [p.id]: text } });
            return (
              <label key={p.id} style={styles.paramRow}>
                <span style={styles.paramLabel} title={p.name}>
                  {p.description || p.name}
                </span>
                {p.kind === 'choice' && p.options.length > 0 ? (
                  <select
                    value={unquoted(value)}
                    onChange={(e) => set(JSON.stringify(e.target.value))}
                    style={styles.selectInput}
                    data-testid={`param-input-${p.name}`}
                  >
                    {p.options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span style={styles.paramControlRow}>
                    <input
                      type="text"
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      style={styles.paramInput}
                      spellCheck={false}
                      aria-label={p.name}
                      data-testid={`param-input-${p.name}`}
                    />
                    <span style={styles.paramUnit}>{p.unit}</span>
                  </span>
                )}
              </label>
            );
          })
        )}
      </div>
      {target === 'part' && (
        <label style={styles.paramRow}>
          <span style={styles.paramLabel}>Boolean</span>
          <select
            value={form.operation}
            onChange={(e) => onChange({ ...form, operation: e.target.value as DeriveOperation })}
            style={styles.selectInput}
            data-testid="components-boolean-select"
            aria-label="Boolean mode against existing bodies"
          >
            {OPERATIONS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <div style={styles.error}>{error}</div>}
      <div style={styles.insertRow}>
        <button
          type="button"
          style={{ ...styles.insertBtn, opacity: target ? 1 : 0.5, cursor: target ? 'pointer' : 'not-allowed' }}
          disabled={!target}
          onClick={onInsert}
          data-testid="components-insert-btn"
        >
          {target === 'assembly' ? 'Insert into the assembly' : 'Insert into the part'}
        </button>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  panel: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 300,
    background: T.surface2,
    borderLeft: `1px solid ${T.borderStrong}`,
    display: 'flex',
    flexDirection: 'column',
    zIndex: 20,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '8px 12px',
    borderBottom: `1px solid ${T.borderStrong}`,
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: T.textMuted,
  },
  closeBtn: {
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    color: T.textTertiary,
    padding: 2,
    display: 'inline-flex',
  },
  content: { flex: 1, overflow: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 },
  searchRow: { position: 'relative' },
  searchIcon: { position: 'absolute', left: 8, top: 8, color: T.textFaint },
  searchInput: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '5px 8px 5px 26px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 4,
    fontSize: 12,
  },
  error: {
    fontSize: 11,
    color: T.dangerStrong,
    background: T.dangerSoft,
    border: `1px solid ${T.dangerBorder}`,
    borderRadius: 4,
    padding: '6px 8px',
  },
  empty: { fontSize: 12, color: T.textMuted, padding: 12, textAlign: 'center' },
  group: { display: 'flex', flexDirection: 'column', gap: 6 },
  groupHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    padding: '2px 0',
    fontSize: 11,
    color: T.textSecondary,
    fontWeight: 600,
  },
  groupName: { flex: 1, textAlign: 'left' },
  groupCount: { fontSize: 10, color: T.textFaint },
  cardGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 },
  card: {
    display: 'flex',
    flexDirection: 'column',
    border: `1px solid ${T.border}`,
    borderRadius: 6,
    background: T.surface,
    cursor: 'pointer',
    padding: 0,
    overflow: 'hidden',
    textAlign: 'left',
  },
  thumbnail: { height: 72, background: T.surface3, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  thumbnailImg: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' },
  placeholder: { fontSize: 10, color: T.textDisabled },
  cardBody: { padding: '4px 6px', display: 'flex', flexDirection: 'column', gap: 2 },
  cardTitleRow: { display: 'flex', alignItems: 'center', gap: 4 },
  cardName: {
    fontSize: 11,
    fontWeight: 600,
    color: T.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: 1,
  },
  standardChip: {
    fontSize: 9,
    fontWeight: 600,
    textTransform: 'uppercase',
    color: T.accentHover,
    background: T.accentSoft,
    padding: '1px 5px',
    borderRadius: 3,
    flexShrink: 0,
  },
  cardMeta: { fontSize: 10, color: T.textMuted, display: 'inline-flex', alignItems: 'center', gap: 3 },
  cardOwner: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  configHeader: { display: 'flex', alignItems: 'center', gap: 6 },
  backBtn: {
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    color: T.textSecondary,
    padding: 2,
    display: 'inline-flex',
  },
  configName: {
    flex: 1,
    fontSize: 13,
    fontWeight: 600,
    color: T.text,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  previewBox: {
    height: 140,
    background: T.surface3,
    borderRadius: 6,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  previewImg: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' },
  description: { fontSize: 11, color: T.textSecondary, margin: 0, lineHeight: 1.4 },
  hint: { fontSize: 11, color: T.textTertiary, margin: 0, fontStyle: 'italic', lineHeight: 1.4 },
  paramList: { display: 'flex', flexDirection: 'column', gap: 8 },
  paramRow: { display: 'flex', flexDirection: 'column', gap: 3 },
  paramLabel: { fontSize: 11, fontWeight: 500, color: T.textSecondary },
  paramControlRow: { display: 'flex', alignItems: 'center', gap: 6 },
  paramInput: {
    flex: 1,
    minWidth: 0,
    padding: '4px 6px',
    fontSize: 12,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 3,
    background: T.surface,
    fontFamily: 'inherit',
    outline: 'none',
    boxSizing: 'border-box',
  },
  paramUnit: { fontSize: 10, color: T.textFaint, fontWeight: 500 },
  selectInput: {
    width: '100%',
    padding: '4px 6px',
    fontSize: 12,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 3,
    background: T.surface,
    fontFamily: 'inherit',
    boxSizing: 'border-box',
  },
  insertRow: {
    display: 'flex',
    justifyContent: 'flex-end',
    paddingTop: 8,
    borderTop: `1px solid ${T.borderSubtle}`,
    marginTop: 'auto',
  },
  insertBtn: {
    padding: '6px 16px',
    fontSize: 12,
    fontWeight: 600,
    background: T.success,
    color: T.onAccent,
    border: 'none',
    borderRadius: 4,
    fontFamily: 'inherit',
  },
  insertedBox: {
    margin: 'auto',
    padding: '24px 18px',
    background: T.successSoft,
    border: `1px solid ${T.success}`,
    borderRadius: 6,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
  },
  insertedTitle: { fontSize: 14, color: T.successText },
  insertedDetail: { fontSize: 12, color: T.textSecondary, textAlign: 'center' },
};
