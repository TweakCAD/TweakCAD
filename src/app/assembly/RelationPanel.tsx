/**
 * Motion Link: two motions, each a joint and its turn or its
 * slide; the first drives (12.2). The link's kind follows from them and
 * shows as a label: two turns make a gear, a turn and a slide of two joints
 * a rack and pinion, the turn and slide of one cylindrical joint a screw. A
 * pick that makes no link is refused at once, in words. The ratio is an
 * expression; Reverse shows its evaluated sign, and turning it over negates
 * the ratio. Opened on an existing link (Edit Motion Link), it reads the
 * link back and rewrites it in place.
 */
import { useState } from 'react';
import { Cog } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { Actions, Check, ErrorLine, ExprField, Note, PanelCard, Row, Select } from '../modeling/panelKit';
import { RELATION_KINDS } from './assembly';
import {
  defaultRatio,
  linkOf,
  motionsOf,
  negatedRatio,
  newRelationForm,
  readRelation,
  relationCommands,
  reversed,
  type Motion,
  type RelationForm,
} from './relations';
import { useAssemblyPanel, type AssemblyPanelSpec } from './usePanel';
import { T } from '../theme/tokens';
import { H } from '../theme/hues';

const SPEC: AssemblyPanelSpec<RelationForm> = {
  title: 'Motion Link',
  create(services, assembly, request) {
    const doc = services.editor.document;
    return request.from ? readRelation(doc, assembly, request.from) : newRelationForm(doc, assembly);
  },
  refusal: 'This motion link names joints the Motion Link panel cannot read; it can be deleted',
  build: (editor, assembly, form) => relationCommands(editor, assembly, form),
};

const keyOf = (m: Motion | null) => (m ? `${m.joint}:${m.move}` : '');

export function RelationPanel(props: PanelProps) {
  const { services, close } = props;
  const panel = useAssemblyPanel(props, SPEC);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (!panel) return null;
  const { form } = panel;
  const doc = services.editor.document;
  const motions = motionsOf(doc, panel.assembly);
  const options = [
    { id: '', label: 'Choose a motion' },
    ...motions.map((m) => ({ id: keyOf(m.motion), label: m.label })),
  ];
  const link = linkOf(doc, panel.assembly, form.first, form.second);
  const kind = link.ok ? link.kind : null;

  /** Takes a pick of one motion, or refuses it when the two make no link. */
  const pick = (slot: 'first' | 'second', key: string) => {
    const motion = motions.find((m) => keyOf(m.motion) === key)?.motion ?? null;
    const next = { ...form, [slot]: motion };
    const made = linkOf(doc, panel.assembly, next.first, next.second);
    if (!made.ok && !made.missing) {
      setRefusal(made.message);
      return;
    }
    setRefusal(null);
    // A ratio still at the old kind's default takes the new kind's.
    const ratio = kind && made.ok && form.ratio === defaultRatio(kind) ? defaultRatio(made.kind) : form.ratio;
    panel.update({ [slot]: motion, ratio });
  };

  const reverse = reversed(doc, panel.assembly, form);
  const flipped = negatedRatio(doc, panel.assembly, form.ratio);
  return (
    <PanelCard
      title={form.editing ? 'Edit Motion Link' : 'Motion Link'}
      icon={<Cog size={14} color={H.indigo} />}
      onClose={close}
    >
      {motions.length === 0 ? (
        <div style={{ fontSize: 12, color: T.textTertiary }}>Add a joint that turns or slides first.</div>
      ) : (
        <>
          <Select label="Motion 1" value={keyOf(form.first)} options={options} onChange={(k) => pick('first', k)} />
          <Select label="Motion 2" value={keyOf(form.second)} options={options} onChange={(k) => pick('second', k)} />
          <Note message={refusal} />
        </>
      )}
      <Row label="Type">
        <span style={{ fontSize: 12, color: T.textSecondary }}>{kind ? RELATION_KINDS[kind].label : '—'}</span>
      </Row>
      <ExprField
        label="Ratio"
        value={form.ratio}
        unit={kind ? RELATION_KINDS[kind].unit : ''}
        onChange={(ratio) => {
          setRefusal(null);
          panel.update({ ratio });
        }}
        onEnter={panel.confirm}
      />
      <Check
        label="Reverse"
        checked={reverse === true}
        onChange={() => {
          setRefusal(null);
          if (flipped !== null && reverse !== null) panel.update({ ratio: flipped });
        }}
      />
      <ErrorLine message={panel.error} />
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
