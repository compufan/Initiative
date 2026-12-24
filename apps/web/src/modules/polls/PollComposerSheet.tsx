import { useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { ApiError, api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import type { ComposerActionProps } from '../types.js';
import {
  MAX_DESCRIPTION,
  MAX_OPTION_LABEL,
  MAX_OPTIONS,
  MAX_QUESTION,
  addDays,
  atMinutes,
  dayFromKey,
  dayKey,
  parseTime,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

/** Moves an entry inside the list; out-of-range targets are ignored. */
function move(values: string[], from: number, to: number): string[] {
  if (to < 0 || to >= values.length) return values;
  const next = values.slice();
  const [entry] = next.splice(from, 1);
  next.splice(to, 0, entry);
  return next;
}

/**
 * Composer action "Umfrage": question, two to thirty options and the three
 * switches that decide how the poll behaves.
 */
export function PollComposerSheet({ conversationId, onClose }: ComposerActionProps) {
  const [question, setQuestion] = useState('');
  const [description, setDescription] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [allowAddOptions, setAllowAddOptions] = useState(false);
  const [hasDeadline, setHasDeadline] = useState(false);
  const [endDay, setEndDay] = useState(() => dayKey(addDays(new Date(), 1)));
  const [endTime, setEndTime] = useState('18:00');
  const [saving, setSaving] = useState(false);
  /** Quiz: welche Optionen richtig sind (gleich lang wie `options`). */
  const [quiz, setQuiz] = useState(false);
  const [richtig, setRichtig] = useState<boolean[]>([false, false]);
  const [erklaerung, setErklaerung] = useState('');

  const filled = options.map((option) => option.trim()).filter((option) => option.length > 0);
  const richtigeGefuellt = options.filter(
    (option, index) => option.trim() && richtig[index],
  ).length;

  function richtigSetzen(index: number, wert: boolean): void {
    setRichtig((current) =>
      current.map((alt, at) => (at === index ? wert : multiple ? alt : wert ? false : alt)),
    );
  }

  function patchOption(index: number, value: string): void {
    setOptions((current) => current.map((option, at) => (at === index ? value : option)));
  }

  function addOption(): void {
    setOptions((current) => (current.length >= MAX_OPTIONS ? current : [...current, '']));
    setRichtig((current) => (current.length >= MAX_OPTIONS ? current : [...current, false]));
  }

  function removeOption(index: number): void {
    setOptions((current) =>
      current.length <= 2 ? current : current.filter((_, at) => at !== index),
    );
    setRichtig((current) =>
      current.length <= 2 ? current : current.filter((_, at) => at !== index),
    );
  }

  function verschieben(from: number, to: number): void {
    setOptions((current) => move(current, from, to));
    setRichtig((current) => {
      if (to < 0 || to >= current.length) return current;
      const next = current.slice();
      const [eintrag] = next.splice(from, 1);
      next.splice(to, 0, eintrag!);
      return next;
    });
  }

  function deadlineIso(): string | null | undefined {
    if (!hasDeadline) return null;
    const day = dayFromKey(endDay);
    const minutes = parseTime(endTime);
    if (!day || minutes == null) return undefined;
    const date = atMinutes(day, minutes);
    return date.getTime() <= Date.now() ? undefined : date.toISOString();
  }

  async function save(): Promise<void> {
    if (saving) return;
    const trimmed = question.trim();
    if (trimmed.length === 0) {
      toast(tr('Die Umfrage braucht eine Frage'), 'error');
      return;
    }
    if (filled.length < 2) {
      toast(tr('Bitte gib mindestens zwei Optionen an'), 'error');
      return;
    }
    if (quiz && (richtigeGefuellt === 0 || richtigeGefuellt >= filled.length)) {
      toast(tr('Markiere mindestens eine richtige und eine falsche Antwort'), 'error');
      return;
    }
    const closesAt = deadlineIso();
    if (closesAt === undefined) {
      toast(tr('Das Ende der Umfrage muss in der Zukunft liegen'), 'error');
      return;
    }

    setSaving(true);
    try {
      await api.polls.create({
        conversationId,
        kind: 'choice',
        question: trimmed.slice(0, MAX_QUESTION),
        description: description.trim() || null,
        options: options
          .map((label, index) => ({ label: label.trim(), richtig: richtig[index] === true }))
          .filter((option) => option.label.length > 0)
          .map((option) => ({
            label: option.label.slice(0, MAX_OPTION_LABEL),
            ...(quiz && option.richtig ? { richtig: true } : {}),
          })),
        multiple,
        anonymous,
        allowAddOptions: quiz ? false : allowAddOptions,
        closesAt,
        ...(quiz ? { quiz: true, erklaerung: erklaerung.trim() || null } : {}),
      });
      onClose();
    } catch (error) {
      toast(
        error instanceof ApiError && error.isOffline
          ? tr('Keine Verbindung – die Umfrage wurde nicht erstellt')
          : error instanceof ApiError
            ? error.message
            : tr('Die Umfrage konnte nicht erstellt werden'),
        'error',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open onClose={onClose} title={tr('Umfrage')}>
      <div className="field">
        <label htmlFor="poll-question">{tr('Frage')}</label>
        <input
          id="poll-question"
          className="input"
          value={question}
          maxLength={MAX_QUESTION}
          placeholder={tr('Worüber stimmen wir ab?')}
          onChange={(event) => setQuestion(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="poll-description">{tr('Beschreibung (optional)')}</label>
        <textarea
          id="poll-description"
          className="textarea"
          value={description}
          maxLength={MAX_DESCRIPTION}
          rows={2}
          placeholder={tr('Kurze Erklärung')}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div className="field">
        <span className="poll-field-label">
          {tr('Optionen')}{' '}
          <span className="muted">
            {tr('({anzahl} von {MAX_OPTIONS})', { anzahl: options.length, MAX_OPTIONS })}
          </span>
        </span>
        <ul className="poll-editor poll-scroll">
          {options.map((option, index) => (
            <li key={index} className="poll-editor-row">
              <input
                className="input"
                value={option}
                maxLength={MAX_OPTION_LABEL}
                placeholder={tr('Option {index}', { index: index + 1 })}
                aria-label={tr('Option {index}', { index: index + 1 })}
                onChange={(event) => patchOption(index, event.target.value)}
              />
              {quiz && (
                <label className="poll-richtig">
                  <input
                    type={multiple ? 'checkbox' : 'radio'}
                    name="poll-richtig"
                    checked={richtig[index] === true}
                    aria-label={tr('Option {index} ist richtig', { index: index + 1 })}
                    onChange={(event) => richtigSetzen(index, event.target.checked)}
                  />
                  <span aria-hidden="true">✓</span>
                </label>
              )}
              <button
                type="button"
                className="icon-btn poll-tool"
                aria-label={tr('Option {index} nach oben', { index: index + 1 })}
                data-tipp={tr('Option {index} nach oben', { index: index + 1 })}
                disabled={index === 0}
                onClick={() => verschieben(index, index - 1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="icon-btn poll-tool"
                aria-label={tr('Option {index} nach unten', { index: index + 1 })}
                data-tipp={tr('Option {index} nach unten', { index: index + 1 })}
                disabled={index === options.length - 1}
                onClick={() => verschieben(index, index + 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="icon-btn poll-tool"
                aria-label={tr('Option {index} entfernen', { index: index + 1 })}
                data-tipp={tr('Option {index} entfernen', { index: index + 1 })}
                disabled={options.length <= 2}
                onClick={() => removeOption(index)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="btn btn-sm"
          disabled={options.length >= MAX_OPTIONS}
          onClick={addOption}
        >
          {tr('＋ Option')}
        </button>
      </div>
      <label className="poll-switch">
        <span>
          {tr('Quiz')}
          <span className="poll-hint">
            {tr('Mit richtiger Antwort – die Auflösung sieht man nach der eigenen Stimme.')}
          </span>
        </span>
        <input type="checkbox" checked={quiz} onChange={(event) => setQuiz(event.target.checked)} />
      </label>
      {quiz && (
        <div className="field">
          <label htmlFor="poll-erklaerung">{tr('Erklärung (optional)')}</label>
          <textarea
            id="poll-erklaerung"
            className="textarea"
            value={erklaerung}
            maxLength={500}
            rows={2}
            placeholder={tr('Warum ist die Antwort richtig?')}
            onChange={(event) => setErklaerung(event.target.value)}
          />
        </div>
      )}
      <label className="poll-switch">
        <span>
          {tr('Mehrfachauswahl')}
          <span className="poll-hint">{tr('Jede Person darf mehrere Optionen wählen.')}</span>
        </span>
        <input
          type="checkbox"
          checked={multiple}
          onChange={(event) => {
            const mehrere = event.target.checked;
            setMultiple(mehrere);
            // Zurück auf Einfachauswahl: höchstens eine richtige Antwort behalten.
            // Sonst gingen mehrere „richtige“ an eine Frage mit nur einer Wahl –
            // und die Knöpfe (jetzt Radios) zeigten nur eine davon an.
            if (!mehrere) {
              setRichtig((current) => {
                const erste = current.indexOf(true);
                return current.map((_, at) => at === erste);
              });
            }
          }}
        />
      </label>
      <label className="poll-switch">
        <span>
          {tr('Anonym')}
          <span className="poll-hint">{tr('Nur du siehst, wer wie gestimmt hat.')}</span>
        </span>
        <input
          type="checkbox"
          checked={anonymous}
          onChange={(event) => setAnonymous(event.target.checked)}
        />
      </label>
      <label className="poll-switch">
        <span>
          {tr('Optionen erlauben')}
          <span className="poll-hint">{tr('Alle dürfen weitere Optionen ergänzen.')}</span>
        </span>
        <input
          type="checkbox"
          checked={allowAddOptions && !quiz}
          disabled={quiz}
          onChange={(event) => setAllowAddOptions(event.target.checked)}
        />
      </label>
      <label className="poll-switch">
        <span>{tr('Ende festlegen')}</span>
        <input
          type="checkbox"
          checked={hasDeadline}
          onChange={(event) => setHasDeadline(event.target.checked)}
        />
      </label>
      {hasDeadline && (
        <div className="poll-deadline">
          <div className="field">
            <label htmlFor="poll-end-day">{tr('Datum')}</label>
            <input
              id="poll-end-day"
              className="input"
              type="date"
              value={endDay}
              onChange={(event) => setEndDay(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="poll-end-time">{tr('Uhrzeit')}</label>
            <input
              id="poll-end-time"
              className="input"
              type="time"
              value={endTime}
              onChange={(event) => setEndTime(event.target.value)}
            />
          </div>
        </div>
      )}
      <div className="row row-between">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
          {tr('Abbrechen')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void save()}
          disabled={saving || question.trim().length === 0 || filled.length < 2}
        >
          {saving ? tr('Wird erstellt …') : tr('Umfrage senden')}
        </button>
      </div>
    </Sheet>
  );
}
