// Vercel Serverless Function: /api/analyze
// Production-hardened for reliable JSON parsing, fast timeouts, and clean node layouts.

function safeJsonParse(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

async function fetchWithTimeout(url, options = {}, ms = 4000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeDiagramPayload(raw, fallbackUrl) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawNodes = Array.isArray(obj.nodes) && obj.nodes.length > 0 ? obj.nodes.slice(0, 7) : [
    { id: 'n1', x: 15, y: 50, layer: '출발', name: '핵심 주제', role: '내용 요약 시작', health: '원활', inData: '원본 링크', outData: '핵심 내용', desc: '입력한 링크의 핵심 주제를 정리했습니다.' },
    { id: 'n2', x: 50, y: 50, layer: '핵심', name: '주요 내용', role: '핵심 포인트 정리', health: '주의', inData: '핵심 내용', outData: '정리된 구조', desc: '본문에서 가장 중요한 내용을 추려냈습니다.' },
    { id: 'n3', x: 85, y: 50, layer: '결론', name: '최종 요약', role: '기억할 포인트', health: '원활', inData: '정리된 구조', outData: '핵심 메시지', desc: '전체 내용을 한눈에 이해할 수 있도록 마무리합니다.' }
  ];

  // Auto-spread nodes cleanly if coordinates are missing or clustered
  const defaultPositions = [
    [14, 50], [38, 27], [38, 73], [63, 50], [86, 50], [63, 27], [63, 73]
  ];
  const nodes = rawNodes.map((n, idx) => {
    const [dx, dy] = defaultPositions[idx] || [14 + (idx % 4) * 24, idx % 2 === 0 ? 30 : 70];
    const nx = Number(n.x);
    const ny = Number(n.y);
    return {
      id: String(n.id || `n${idx + 1}`),
      x: Number.isFinite(nx) ? Math.max(14, Math.min(86, nx)) : dx,
      y: Number.isFinite(ny) ? Math.max(22, Math.min(76, ny)) : dy,
      layer: String(n.layer || '단계'),
      name: String(n.name || `단계 ${idx + 1}`),
      role: String(n.role || ''),
      health: n.health === '주의' ? '주의' : '원활',
      color: n.health === '주의' ? 'amber' : 'zinc',
      inData: String(n.inData || '-'),
      outData: String(n.outData || '-'),
      desc: String(n.desc || '')
    };
  });

  // Check for overlapping coordinates and fall back to clean grid positions if needed
  let hasOverlap = false;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (Math.abs(nodes[i].x - nodes[j].x) < 16 && Math.abs(nodes[i].y - nodes[j].y) < 18) {
        hasOverlap = true;
      }
    }
  }
  if (hasOverlap) {
    nodes.forEach((n, idx) => {
      const [dx, dy] = defaultPositions[idx] || [14 + (idx % 4) * 24, idx % 2 === 0 ? 30 : 70];
      n.x = dx;
      n.y = dy;
    });
  }

  const nodeIds = new Set(nodes.map(n => n.id));
  let edges = Array.isArray(obj.edges)
    ? obj.edges.filter(e => e && nodeIds.has(String(e.from)) && nodeIds.has(String(e.to)) && e.from !== e.to)
        .map(e => ({ from: String(e.from), to: String(e.to) }))
    : [];

  if (edges.length === 0 && nodes.length > 1) {
    for (let i = 0; i < nodes.length - 1; i++) {
      edges.push({ from: nodes[i].id, to: nodes[i + 1].id });
    }
  }

  return {
    sourceUrl: String(obj.sourceUrl || fallbackUrl || ''),
    sourceType: String(obj.sourceType || '요약'),
    title: String(obj.title || '구조 요약'),
    overview: String(obj.overview || ''),
    summary: Array.isArray(obj.summary) && obj.summary.length > 0 ? obj.summary.map(String) : ['핵심 내용을 정리했습니다.'],
    stack: Array.isArray(obj.stack) ? obj.stack.map(String).slice(0, 6) : [],
    nodes,
    edges,
    roasts: Array.isArray(obj.roasts) ? obj.roasts.map(r => ({
      title: String(r.title || '참고 포인트'),
      severity: String(r.severity || '참고'),
      fix: String(r.fix || '')
    })) : []
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Vercel 환경변수 GEMINI_API_KEY가 설정되지 않았습니다.' });
  }

  let body = {};
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  } catch (e) {
    return res.status(400).json({ error: '잘못된 요청 형식입니다.' });
  }

  // Mode 1: Real AI Q&A
  if (body.mode === 'qa') {
    const { question = '', context = {}, history = [] } = body;
    if (!String(question).trim()) return res.status(400).json({ error: '질문이 비어 있습니다.' });

    const historyText = Array.isArray(history)
      ? history.slice(-6).map(m => `${m.role === 'user' ? '사용자' : 'AI'}: ${m.text}`).join('\n')
      : '';

    const qaPrompt = `
당신은 친절하고 똑똑한 만능 AI 어시스턴트입니다.
사용자가 현재 보고 있는 링크/콘텐츠에 대해 물어보면 아래 참고 정보를 바탕으로 정확하고 알기 쉽게 대답하고,
만약 링크와 관련 없는 일반 질문(과학, 역사, 코딩, 일상 등 무엇이든)을 하더라도 일반 AI처럼 제한 없이 성실하고 정확하게 답변하세요.
답변은 한국어로 깔끔하고 이해하기 쉽게 작성하세요.

[현재 화면의 링크/콘텐츠 참고 정보]
- 제목: ${context.title || '없음'}
- 출처 링크: ${context.sourceUrl || '없음'}
- 전체 해설: ${context.overview || ''}
- 핵심 키워드: ${(context.stack || []).join(', ')}
- 요약: ${(context.summary || []).join(' / ')}
- 단계별 구성: ${(context.nodes || []).map(n => `${n.name}(${n.role})`).join(', ')}

[최근 대화 기록]
${historyText || '없음'}

사용자 질문: ${question}
`;
    try {
      const gRes = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: qaPrompt }] }] })
        },
        18000
      );
      const gData = await gRes.json();
      if (!gRes.ok) {
        return res.status(gRes.status).json({ error: gData?.error?.message || 'Gemini API 오류' });
      }
      const answer = gData?.candidates?.[0]?.content?.parts?.[0]?.text || '답변을 생성하지 못했습니다.';
      return res.status(200).json({ answer: answer.trim() });
    } catch (err) {
      return res.status(500).json({ error: 'AI 응답 시간이 초과되었거나 오류가 발생했습니다.' });
    }
  }

  // Mode 2: Universal Content & Link Diagram Analysis
  const { source = '', rawCode = '' } = body;
  if (!source && !rawCode) {
    return res.status(400).json({ error: '링크나 내용을 입력해 주세요.' });
  }

  let fetchedContext = '';
  const trimmedSource = String(source).trim();

  // 1. GitHub URL (with 3.5s timeout so Vercel never times out)
  const ghMatch = trimmedSource.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/i);
  if (ghMatch) {
    const owner = ghMatch[1];
    const repo = ghMatch[2].replace(/\.git$/i, '');
    try {
      const [repoRes, langRes, contentsRes, readmeRes] = await Promise.all([
        fetchWithTimeout(`https://api.github.com/repos/${owner}/${repo}`, {}, 3500),
        fetchWithTimeout(`https://api.github.com/repos/${owner}/${repo}/languages`, {}, 3500),
        fetchWithTimeout(`https://api.github.com/repos/${owner}/${repo}/contents`, {}, 3500),
        fetchWithTimeout(`https://api.github.com/repos/${owner}/${repo}/readme`, {}, 3500)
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
    } catch (e) {}
  }

  // 2. YouTube or Web URL (with 3.5s timeout)
  if (!fetchedContext && trimmedSource.startsWith('https://')) {
    try {
      if (trimmedSource.includes('youtube.com') || trimmedSource.includes('youtu.be')) {
        const oRes = await fetchWithTimeout(`https://noembed.com/embed?url=${encodeURIComponent(trimmedSource)}`, {}, 3500);
        if (oRes.ok) {
          const o = await oRes.json();
          if (o?.title) fetchedContext += `YouTube Title: ${o.title}\nChannel: ${o.author_name || ''}\n`;
        }
      }
      const pageRes = await fetchWithTimeout(trimmedSource, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ArchLens/1.0)' }
      }, 3500);
      if (pageRes.ok) {
        const html = await pageRes.text();
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
        const bodyText = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .slice(0, 5500);
        fetchedContext += `Page Title: ${titleMatch ? titleMatch[1].trim() : ''}\nMeta: ${descMatch ? descMatch[1].trim() : ''}\nBody: ${bodyText}`;
      }
    } catch (e) {}
  }

  const prompt = `
당신은 책 리뷰, 블로그 글, 유튜브 영상, 코딩 프로젝트 등 어떤 콘텐츠든 누구나 5초 만에 이해할 수 있는 '한눈에 보이는 흐름도'와 쉬운 설명으로 정리해 주는 AI 큐레이터입니다.

중요 규칙:
1. 책 리뷰, 에세이, 일반 블로그, 일상 유튜브 영상 등 개발과 무관한 글이라면 절대 서버·DB·API 같은 코딩 용어를 억지로 쓰지 마세요. 그 글이나 책의 핵심 개념 흐름(예: 배경 → 핵심 아이디어 → 실천 방법 → 결론)을 4~6개 카드로 시각화하세요.
2. 반대로 GitHub나 개발 블로그라면 기술 구조를 초보자도 이해하기 쉬운 한국어로 정리하세요.
3. 모든 설명은 비전공자도 바로 이해할 수 있을 만큼 쉽고 친절한 한국어로 작성하세요.
4. 반드시 아래 순수 JSON 형식만 반환하세요.

입력 URL/키워드: ${trimmedSource}
추가 텍스트: ${String(rawCode).slice(0, 4000)}
웹페이지에서 읽어온 실제 내용:
${fetchedContext.slice(0, 7500)}

JSON 스키마:
{
  "sourceUrl": "string",
  "sourceType": "책/블로그 | YouTube | GitHub | 글 요약",
  "title": "이해하기 쉬운 한국어 제목",
  "overview": "이 글/책/영상/프로젝트가 무슨 내용인지 전체를 3~4문장으로 쉽게 풀어쓴 해설",
  "summary": ["핵심 1", "핵심 2", "핵심 3"],
  "stack": ["핵심키워드1", "핵심키워드2", "핵심키워드3", "핵심키워드4"],
  "nodes": [
    {
      "id": "n1",
      "x": 14,
      "y": 50,
      "layer": "배경 | 핵심 | 방법 | 결론",
      "name": "카드 제목 (10자 이내)",
      "role": "한 줄 요약 (15자 이내)",
      "health": "원활 또는 주의",
      "inData": "이전 흐름",
      "outData": "다음 흐름",
      "desc": "이 부분에 대한 쉽고 친절한 2~3문장 설명"
    }
  ],
  "edges": [
    { "from": "n1", "to": "n2" }
  ],
  "roasts": [
    { "title": "놓치기 쉬운 포인트 / 생각해볼 점", "severity": "중요 | 참고", "fix": "쉽게 이해하거나 바로 적용할 수 있는 팁" }
  ]
}
`;

  try {
    const geminiRes = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      },
      18000
    );

    const data = await geminiRes.json();
    if (!geminiRes.ok) {
      return res.status(geminiRes.status).json({ error: data?.error?.message || 'Gemini API 호출 실패' });
    }
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({ error: 'Gemini 응답이 비어 있습니다.' });
    }
    const parsed = safeJsonParse(rawText);
    const normalized = normalizeDiagramPayload(parsed, trimmedSource);
    return res.status(200).json(normalized);
  } catch (err) {
    return res.status(500).json({ error: '내용을 정리하는 중 서버 오류가 발생했습니다.' });
  }
}
