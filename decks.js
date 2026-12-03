// Lädt und prüft die Fragen-Dateien aus dem Ordner ./fragen
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const FRAGEN_DIR = path.join(__dirname, 'fragen');
const LETTERS = 'ABCDEFGHIJ';

function letterToIndex(value, optionCount, where) {
  if (typeof value === 'number' && Number.isInteger(value)) {
    // Zahlen werden als 1-basiert interpretiert (1 = erste Antwort)
    const idx = value - 1;
    if (idx < 0 || idx >= optionCount) throw new Error(`${where}: "richtig: ${value}" gibt es nicht`);
    return idx;
  }
  const s = String(value).trim().toUpperCase();
  const idx = LETTERS.indexOf(s);
  if (s.length !== 1 || idx < 0 || idx >= optionCount) {
    throw new Error(`${where}: "richtig: ${value}" passt zu keiner Antwort (erlaubt: ${LETTERS.slice(0, optionCount).split('').join(', ')})`);
  }
  return idx;
}

// Kurzform für die id eines Teil-Fragensatzes, z. B. "Herzrhythmusstörungen" → "herzrhythmusstoerungen"
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseDeck(id, text) {
  if (id.includes('~')) throw new Error(`${id}: der Dateiname darf kein "~" enthalten (trennt Datei und Thema)`);
  const raw = yaml.load(text);
  if (!raw || typeof raw !== 'object') throw new Error(`${id}: Datei ist leer oder kein gültiges YAML`);
  if (!Array.isArray(raw.fragen) || raw.fragen.length === 0) {
    throw new Error(`${id}: "fragen:" fehlt oder ist leer`);
  }
  const questions = raw.fragen.map((q, i) => {
    const where = `${id}, Frage ${i + 1}${q && q.folie != null ? ` (Folie ${q.folie})` : ''}`;
    if (!q || typeof q !== 'object') throw new Error(`${where}: ungültiger Eintrag`);
    if (!q.frage || typeof q.frage !== 'string') throw new Error(`${where}: "frage:" fehlt`);
    if (q.thema != null && (typeof q.thema !== 'string' || !slugify(q.thema))) throw new Error(`${where}: "thema:" ist ungültig`);
    if (!Array.isArray(q.antworten) || q.antworten.length < 2) {
      throw new Error(`${where}: mindestens zwei "antworten:" nötig`);
    }
    if (q.antworten.length > LETTERS.length) throw new Error(`${where}: höchstens ${LETTERS.length} Antworten`);
    const options = q.antworten.map((a, j) => {
      if (a == null || String(a).trim() === '') throw new Error(`${where}: Antwort ${LETTERS[j]} ist leer`);
      return String(a);
    });
    if (q.richtig == null) throw new Error(`${where}: "richtig:" fehlt`);
    const richtigList = Array.isArray(q.richtig) ? q.richtig : [q.richtig];
    if (richtigList.length === 0) throw new Error(`${where}: "richtig:" ist leer`);
    const correct = [...new Set(richtigList.map((r) => letterToIndex(r, options.length, where)))].sort((a, b) => a - b);
    return {
      slide: q.folie != null ? String(q.folie) : String(i + 1),
      text: q.frage.trim(),
      options,
      correct,
      multi: correct.length > 1,
      explanation: q.erklaerung ? String(q.erklaerung).trim() : '',
      topic: q.thema ? q.thema.trim() : null,
    };
  });
  const title = raw.titel ? String(raw.titel) : id;
  return { id, title, questions, topics: groupTopics(id, title, questions) };
}

// Teil-Fragensätze je "thema:" (Reihenfolge = erstes Auftreten in der Datei)
function groupTopics(id, title, questions) {
  if (questions.every((q) => !q.topic)) return [];
  const missing = questions.findIndex((q) => !q.topic);
  if (missing >= 0) {
    throw new Error(`${id}, Frage ${missing + 1} (Folie ${questions[missing].slide}): "thema:" fehlt – entweder bekommen alle Fragen der Datei ein Thema oder keine`);
  }
  const topics = new Map();
  for (const q of questions) {
    const slug = slugify(q.topic);
    const t = topics.get(slug);
    if (t && t.topic !== q.topic) throw new Error(`${id}: die Themen "${t.topic}" und "${q.topic}" ergeben dieselbe Kurzform "${slug}"`);
    if (t) t.questions.push(q);
    else topics.set(slug, { id: `${id}~${slug}`, title: `${title} – ${q.topic}`, topic: q.topic, parent: id, questions: [q] });
  }
  return [...topics.values()];
}

function listDeckFiles() {
  if (!fs.existsSync(FRAGEN_DIR)) return [];
  return fs
    .readdirSync(FRAGEN_DIR)
    .filter((f) => /\.ya?ml$/i.test(f) && !f.startsWith('_'))
    .sort();
}

// Liefert alle Fragensätze; fehlerhafte Dateien werden mit Fehlermeldung aufgeführt.
// Teil-Fragensätze (je Thema) folgen direkt auf ihre Datei und haben "parent" gesetzt.
function loadAllDecks() {
  return listDeckFiles().flatMap((file) => {
    const id = file.replace(/\.ya?ml$/i, '');
    try {
      const deck = parseDeck(id, fs.readFileSync(path.join(FRAGEN_DIR, file), 'utf8'));
      return [deck, ...deck.topics];
    } catch (err) {
      return [{ id, title: id, questions: [], error: err.message }];
    }
  });
}

// id "03-pathologie-herz" lädt die ganze Datei, "03-pathologie-herz~herzinfarkt" nur ein Thema
function loadDeck(id) {
  const [fileId, slug] = id.split('~');
  const file = listDeckFiles().find((f) => f.replace(/\.ya?ml$/i, '') === fileId);
  if (!file) throw new Error(`Fragensatz "${id}" nicht gefunden`);
  const deck = parseDeck(fileId, fs.readFileSync(path.join(FRAGEN_DIR, file), 'utf8'));
  if (slug == null) return deck;
  const topic = deck.topics.find((t) => t.id === id);
  if (!topic) throw new Error(`Fragensatz "${id}" nicht gefunden`);
  return topic;
}

module.exports = { loadAllDecks, loadDeck, LETTERS, FRAGEN_DIR };
