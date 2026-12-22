const fs = require('fs');
const path = require('path');

const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite';

function cleanJson(text) {
  return JSON.parse(
    String(text || '')
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim()
  );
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
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const resumeText = String(body.resumeText || '').trim().slice(0, 18000);

    if (resumeText.length < 15) {
      return res.status(400).json({ error: 'Please provide at least a few lines of resume text.' });
    }

    const systemPrompt = fs.readFileSync(
      path.join(process.cwd(), 'brain', 'pass1_extract.txt'),
      'utf8'
    );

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
        contents: [{ role: 'user', parts: [{ text: 'RESUME TEXT:\n' + resumeText }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json'
        }
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(502).json({ error: data?.error?.message || 'Gemini API error' });
    }

    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = cleanJson(raw);

    return res.status(200).json({
      role: String(parsed.role || '').trim(),
      ind: String(parsed.ind || '').trim(),
      skills: Array.isArray(parsed.skills) ? parsed.skills.slice(0, 10) : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks.slice(0, 8) : [],
      accountability: {
        budgetSignOff: Boolean(parsed.accountability?.budgetSignOff),
        legalOrClientLiability: Boolean(parsed.accountability?.legalOrClientLiability)
      }
    });
  } catch (err) {
    return res.status(500).json({ error: 'Could not extract profile: ' + err.message });
  }
};
