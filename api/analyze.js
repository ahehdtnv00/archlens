// Vercel Serverless Function: /api/analyze
// Visitors never enter an API key — set GEMINI_API_KEY in Vercel Environment Variables.

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server GEMINI_API_KEY is not configured' });
  }

  const { source = '', rawCode = '' } = req.body || {};
  if (!source && !rawCode) {
    return res.status(400).json({ error: 'Missing source or rawCode' });
  }

  let fetchedContext = '';
  const trimmedSource = String(source).trim();

  // 1. GitHub URL: fetch repo metadata, languages, file list, and README
  const ghMatch = trimmedSource.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (ghMatch) {
    const owner = ghMatch[1];
    const repo = ghMatch[2].replace(/\.git$/i, '');
    try {
      const [repoRes, langRes, contentsRes, readmeRes] = await Promise.all([
        fetch(`https://api.github.com/repos/${owner}/${repo}`),
        fetch(`https://api.github.com/repos/${owner}/${repo}/languages`),
        fetch(`https://api.github.com/repos/${owner}/${repo}/contents`),
        fetch(`https://api.github.com/repos/${owner}/${repo}/readme`)
      ]);
      const parts = [];
      if (repoRes.ok) {
        const r = await repoRes.json();
        parts.push(`Repo: ${r.full_name} | Description: ${r.description || ''}`);
      }
      if (langRes.ok) {
        const l = await langRes.json();
        parts.push(`Languages: ${Object.keys(l).join(', ')}`);
      }
      if (contentsRes.ok) {
        const c = await contentsRes.json();
        if (Array.isArray(c)) parts.push(`Files: ${c.map(x => x.name).slice(0, 30).join(', ')}`);
      }
      if (readmeRes.ok) {
        const rm = await readmeRes.json();
        if (rm?.content) {
          parts.push(`README:\n${Buffer.from(rm.content, 'base64').toString('utf8').slice(0, 5000)}`);
        }
      }
      fetchedContext = parts.join('\n');
    } catch (e) {
      // Fallback below
    }
  }

  // 2. YouTube or General Blog URL: fetch metadata & page text server-side (no CORS restriction)
  if (!fetchedContext && trimmedSource.startsWith('https://')) {
    try {
      if (trimmedSource.includes('youtube.com') || trimmedSource.includes('youtu.be')) {
        const oRes = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(trimmedSource)}`);
        if (oRes.ok) {
          const o = await oRes.json();
          if (o?.title) fetchedContext += `YouTube Title: ${o.title}\nChannel: ${o.author_name || ''}\n`;
        }
      }
      const pageRes = await fetch(trimmedSource, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ArchLens/1.0)' }
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
        const bodyText = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .slice(0, 6000);
        fetchedContext += `Page Title: ${titleMatch ? titleMatch[1].trim() : ''}\nMeta: ${descMatch ? descMatch[1].trim() : ''}\nBody: ${bodyText}`;
      }
    } catch (e) {
      // Proceed with available source string
    }
  }

  const prompt = `
당신은 시니어 소프트웨어 아키텍트입니다. 아래 실제 링크에서 추출한 내용과 코드를 분석해 인터랙티브 아키텍처 다이어그램 JSON을 생성하세요.
반드시 아래 JSON 스키마만 반환하세요(순수 JSON).

입력 URL/키워드: ${trimmedSource}
추가 코드/텍스트: ${String(rawCode).slice(0, 4000)}
추출된 실제 콘텐츠:
${fetchedContext.slice(0, 8000)}

JSON 스키마:
{
  "sourceUrl": "string",
  "sourceType": "YouTube | Tech Blog | GitHub | Code Snippet",
  "title": "한국어 프로젝트 제목",
  "summary": ["핵심 흐름 1", "핵심 흐름 2", "핵심 흐름 3"],
  "scores": [
    { "label": "확장성 (Scalability)", "value": 85, "color": "bg-cyan-400" },
    { "label": "응답 속도 (Latency)", "value": 82, "color": "bg-indigo-400" },
    { "label": "유지보수성 (Maintainability)", "value": 88, "color": "bg-emerald-400" }
  ],
  "stack": ["기술1", "기술2", "기술3"],
  "nodes": [
    {
      "id": "n1",
      "x": 12,
      "y": 42,
      "layer": "CLIENT | API | AI ENGINE | CACHE | STORAGE",
      "name": "노드 이름",
      "role": "짧은 역할 설명",
      "health": "안정",
      "color": "cyan",
      "tags": ["태그1", "태그2"],
      "inData": "입력 데이터",
      "outData": "출력 데이터",
      "desc": "상세 설명"
    }
  ],
  "edges": [
    { "from": "n1", "to": "n2", "bottleneck": false }
  ],
  "roasts": [
    { "title": "촌철살인 지적 제목", "severity": "높음", "fix": "구체적 개선 방법" }
  ]
}
`;

  try {
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      }
    );

    const data = await geminiRes.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({ error: 'Empty response from Gemini' });
    }
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed.nodes)) {
      parsed.nodes = parsed.nodes.map((n, idx) => ({
        ...n,
        id: n.id || `n${idx + 1}`,
        x: Math.max(10, Math.min(88, Number(n.x) || (12 + idx * 18))),
        y: Math.max(15, Math.min(72, Number(n.y) || 42))
      }));
    }
    return res.status(200).json(parsed);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to analyze architecture' });
  }
}
