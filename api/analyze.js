const fs = require('fs');
const path = require('path');

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

function cleanJson(text) {
  return JSON.parse(
    String(text || '')
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim()
  );
}

function classifyItem(text, rubric) {
  const lower = String(text || '').toLowerCase();
  const { humanAnchored, automatable, augmented } = rubric.buckets;

  if (humanAnchored.keywords.some((k) => lower.includes(k))) {
    return { lv: humanAnchored.label, c: humanAnchored.code, n: humanAnchored.note };
  }
  if (automatable.keywords.some((k) => lower.includes(k))) {
    return { lv: automatable.label, c: automatable.code, n: automatable.note };
  }
  return { lv: augmented.label, c: augmented.code, n: augmented.note };
}

function scoreProfile(profile, rubric) {
  const sk = (profile.skills || []).map((name) => ({
    name,
    ...classifyItem(name, rubric)
  }));
  const tk = (profile.tasks || []).map((name) => ({
    name,
    ...classifyItem(name, rubric)
  }));

  const all = sk.concat(tk);
  const total = Math.max(1, all.length);
  const humanCount = all.filter((x) => x.c === 'e').length;
  const autoCount = all.filter((x) => x.c === 'r').length;

  let boost = 0;
  if (profile.accountability?.budgetSignOff) {
    boost += rubric.accountabilityBoost.budgetSignOff || 0;
  }
  if (profile.accountability?.legalOrClientLiability) {
    boost += rubric.accountabilityBoost.legalOrClientLiability || 0;
  }

  const c = rubric.clamp;
  let pH = Math.round((humanCount / total) * 100) + boost;
  pH = Math.min(c.maxHuman, Math.max(c.minHuman, pH));

  let pA = Math.round((autoCount / total) * 100) - Math.round(boost * 0.5);
  pA = Math.min(c.maxAutomatable, Math.max(c.minAutomatable, pA));

  if (pH + pA > 88) {
    pA = Math.max(c.minAutomatable, 88 - pH);
  }
  const pG = Math.max(12, 100 - pH - pA);

  const rawScore = Math.round(pH + pG * 0.76);
  const sc = Math.min(c.maxScore, Math.max(c.minScore, rawScore));

  return { sc, pA, pG, pH, sk, tk };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY_RISE;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not set in Vercel.' });
  }

  try {
    const profile = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    if (!profile.role || !Array.isArray(profile.skills) || !Array.isArray(profile.tasks)) {
      return res.status(400).json({ error: 'Incomplete verified profile.' });
    }

    const rubric = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'brain', 'rubric.json'), 'utf8')
    );
    const systemPrompt = fs.readFileSync(
      path.join(process.cwd(), 'brain', 'pass2_report.txt'),
      'utf8'
    );

    // Step 1: Deterministic backend math (never hallucinated)
    const scores = scoreProfile(profile, rubric);

    // Step 2: Pass 2 copywriting synthesis via Gemini Flash-Lite
    const userPayload = {
      role: profile.role,
      industry: profile.ind || 'General',
      accountability: profile.accountability || {},
      lockedScores: {
        resilienceScore: scores.sc,
        automatablePercent: scores.pA,
        augmentedPercent: scores.pG,
        humanAnchoredPercent: scores.pH
      },
      classifiedSkills: scores.sk.map((s) => s.name + ' -> ' + s.lv),
      classifiedTasks: scores.tk.map((t) => t.name + ' -> ' + t.lv)
    };

    const apiUrl = [
      'https:',
      '',
      'generativelanguage.googleapis.com',
      'v1beta',
      'models',
      MODEL + ':generateContent'
    ].join('/');

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig: {
          temperature: 0.35,
          responseMimeType: 'application/json'
        }
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(502).json({ error: data?.error?.message || 'Gemini API error' });
    }

    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    const narrative = cleanJson(raw);

    return res.status(200).json({
      role: profile.role,
      ind: profile.ind || 'General',
      sc: scores.sc,
      pA: scores.pA,
      pG: scores.pG,
      pH: scores.pH,
      sk: scores.sk,
      tk: scores.tk,
      verdict: narrative.verdict,
      h2: narrative.h2,
      h5: narrative.h5,
      acts: narrative.acts
    });
  } catch (err) {
    return res.status(500).json({ error: 'Could not generate report: ' + err.message });
  }
};
