/**
 * PDF Audio Reader
 * - Renders PDF pages using PDF.js
 * - Extracts text with positional info to build a text overlay layer
 * - Uses Web Speech API (SpeechSynthesis) to read text aloud
 * - Highlights the sentence currently being read in the text layer
 */

(function () {
  'use strict';

  // ── DOM Elements ──────────────────────────────
  const fileInput = document.getElementById('file-input');
  const fileName  = document.getElementById('file-name');
  const prevBtn   = document.getElementById('prev-page');
  const nextBtn   = document.getElementById('next-page');
  const pageInfo  = document.getElementById('page-info');
  const playBtn   = document.getElementById('play-btn');
  const stopBtn   = document.getElementById('stop-btn');
  const playIcon  = document.getElementById('play-icon');
  const pauseIcon = document.getElementById('pause-icon');
  const voiceSelect = document.getElementById('voice-select');
  const speedRange  = document.getElementById('speed-range');
  const speedValue  = document.getElementById('speed-value');
  const dropZone    = document.getElementById('drop-zone');
  const pdfViewer   = document.getElementById('pdf-viewer');
  const canvas      = document.getElementById('pdf-canvas');
  const textLayer   = document.getElementById('text-layer');
  const viewerContainer = document.getElementById('viewer-container');
  const ctx = canvas.getContext('2d');

  // ── State ─────────────────────────────────────
  let pdfDoc       = null;
  let currentPage  = 1;
  let totalPages   = 0;
  let scale        = 1.5;
  let pageTextItems = [];   // text items for current page
  let sentences     = [];   // sentences split from text items
  let textSpans     = [];   // DOM spans in the text layer

  let isSpeaking    = false;
  let isPaused      = false;
  let currentSentenceIdx = 0;
  let currentUtterance   = null;

  // ── Voice Setup ───────────────────────────────
  function populateVoices() {
    const voices = speechSynthesis.getVoices();
    voiceSelect.innerHTML = '';

    // Prefer Japanese voices, then show all
    const jaVoices = voices.filter(v => v.lang.startsWith('ja'));
    const otherVoices = voices.filter(v => !v.lang.startsWith('ja'));
    const sorted = [...jaVoices, ...otherVoices];

    sorted.forEach((voice, i) => {
      const opt = document.createElement('option');
      opt.value = voices.indexOf(voice);
      opt.textContent = `${voice.name} (${voice.lang})`;
      if (voice.default && jaVoices.length === 0) opt.selected = true;
      if (i === 0 && jaVoices.length > 0) opt.selected = true;
      voiceSelect.appendChild(opt);
    });
  }

  speechSynthesis.addEventListener('voiceschanged', populateVoices);
  populateVoices();

  speedRange.addEventListener('input', () => {
    speedValue.textContent = parseFloat(speedRange.value).toFixed(1) + 'x';
  });

  // ── File Loading ──────────────────────────────
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) loadPDF(file);
  });

  // Drag & drop
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });

  dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('drag-over');
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type === 'application/pdf') {
      loadPDF(file);
    }
  });

  async function loadPDF(file) {
    stopSpeaking();
    fileName.textContent = file.name;

    const arrayBuffer = await file.arrayBuffer();
    pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    totalPages = pdfDoc.numPages;
    currentPage = 1;

    dropZone.style.display = 'none';
    pdfViewer.style.display = '';

    enableControls();
    await renderPage(currentPage);
  }

  function enableControls() {
    playBtn.disabled = false;
    stopBtn.disabled = false;
    updatePageButtons();
  }

  function updatePageButtons() {
    prevBtn.disabled = currentPage <= 1;
    nextBtn.disabled = currentPage >= totalPages;
    pageInfo.textContent = `${currentPage} / ${totalPages}`;
  }

  // ── Page Navigation ───────────────────────────
  prevBtn.addEventListener('click', async () => {
    if (currentPage <= 1) return;
    stopSpeaking();
    currentPage--;
    await renderPage(currentPage);
  });

  nextBtn.addEventListener('click', async () => {
    if (currentPage >= totalPages) return;
    stopSpeaking();
    currentPage++;
    await renderPage(currentPage);
  });

  // ── Render PDF Page ───────────────────────────
  async function renderPage(pageNum) {
    const page = await pdfDoc.getPage(pageNum);

    // Determine scale to fit width
    const containerWidth = viewerContainer.clientWidth - 48;
    const unscaledViewport = page.getViewport({ scale: 1 });
    scale = Math.min(containerWidth / unscaledViewport.width, 2.5);

    const viewport = page.getViewport({ scale });
    canvas.width  = viewport.width;
    canvas.height = viewport.height;

    await page.render({ canvasContext: ctx, viewport }).promise;

    // Build text layer
    const textContent = await page.getTextContent();
    buildTextLayer(textContent, viewport);
    updatePageButtons();
  }

  // ── Text Layer ────────────────────────────────
  function buildTextLayer(textContent, viewport) {
    textLayer.innerHTML = '';
    textSpans = [];
    pageTextItems = [];

    textContent.items.forEach((item) => {
      if (!item.str || item.str.trim() === '') return;

      const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);

      const span = document.createElement('span');
      span.textContent = item.str;

      // Position the span
      const fontSize = Math.hypot(tx[0], tx[1]);
      const left = tx[4];
      const top  = tx[5] - fontSize;

      span.style.left     = `${left}px`;
      span.style.top      = `${top}px`;
      span.style.fontSize = `${fontSize}px`;
      span.style.fontFamily = item.fontName || 'sans-serif';

      // Scale width to match PDF rendering
      if (item.width > 0) {
        const renderedWidth = item.width * scale;
        span.style.letterSpacing = '0px';
        // Use scaleX to match the exact width
        const spanWidth = measureTextWidth(item.str, fontSize, item.fontName);
        if (spanWidth > 0) {
          const scaleX = renderedWidth / spanWidth;
          span.style.transform = `scaleX(${scaleX})`;
        }
      }

      textLayer.appendChild(span);
      textSpans.push(span);
      pageTextItems.push({ text: item.str, span });
    });

    // Build sentences from text items
    buildSentences();
  }

  function measureTextWidth(text, fontSize, fontFamily) {
    const measureCanvas = document.createElement('canvas');
    const measureCtx = measureCanvas.getContext('2d');
    measureCtx.font = `${fontSize}px ${fontFamily || 'sans-serif'}`;
    return measureCtx.measureText(text).width;
  }

  /**
   * Merge text items into sentences.
   * Japanese text: split by 。！？
   * Other text: split by . ! ?
   */
  function buildSentences() {
    sentences = [];
    let currentSentence = { text: '', spans: [] };

    pageTextItems.forEach((item) => {
      const text = item.text;
      currentSentence.text += text;
      currentSentence.spans.push(item.span);

      // Check if text ends with sentence-ending punctuation
      if (/[。！？\.\!\?]\s*$/.test(text) || /[。！？\.\!\?]/.test(text)) {
        if (currentSentence.text.trim()) {
          sentences.push({ ...currentSentence });
        }
        currentSentence = { text: '', spans: [] };
      }
    });

    // Push remaining text as a sentence
    if (currentSentence.text.trim()) {
      sentences.push(currentSentence);
    }
  }

  // ── Speech Synthesis ──────────────────────────
  playBtn.addEventListener('click', () => {
    if (!pdfDoc) return;

    if (isPaused) {
      resumeSpeaking();
    } else if (isSpeaking) {
      pauseSpeaking();
    } else {
      startSpeaking();
    }
  });

  stopBtn.addEventListener('click', stopSpeaking);

  function startSpeaking() {
    if (sentences.length === 0) return;

    isSpeaking = true;
    isPaused = false;
    currentSentenceIdx = 0;
    updatePlayButton();
    speakSentence(currentSentenceIdx);
  }

  function speakSentence(idx) {
    if (idx >= sentences.length) {
      // Auto-advance to next page
      if (currentPage < totalPages) {
        currentPage++;
        renderPage(currentPage).then(() => {
          currentSentenceIdx = 0;
          speakSentence(0);
        });
      } else {
        stopSpeaking();
      }
      return;
    }

    const sentence = sentences[idx];

    // Clear old highlights
    clearHighlights();

    // Highlight current sentence spans
    sentence.spans.forEach(span => {
      span.classList.add('reading-sentence');
    });

    // Scroll the highlighted sentence into view
    if (sentence.spans[0]) {
      sentence.spans[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    // Create utterance
    const utterance = new SpeechSynthesisUtterance(sentence.text);
    currentUtterance = utterance;

    // Set voice
    const voices = speechSynthesis.getVoices();
    const voiceIdx = parseInt(voiceSelect.value, 10);
    if (!isNaN(voiceIdx) && voices[voiceIdx]) {
      utterance.voice = voices[voiceIdx];
    }

    utterance.rate = parseFloat(speedRange.value);
    utterance.pitch = 1;

    // Word boundary event — highlight the active word/segment
    utterance.addEventListener('boundary', (event) => {
      if (event.name === 'word') {
        highlightActiveWord(sentence, event.charIndex, event.charLength);
      }
    });

    utterance.addEventListener('end', () => {
      if (!isSpeaking) return;
      currentSentenceIdx = idx + 1;
      speakSentence(currentSentenceIdx);
    });

    utterance.addEventListener('error', (e) => {
      if (e.error === 'canceled' || e.error === 'interrupted') return;
      console.error('Speech error:', e);
      currentSentenceIdx = idx + 1;
      speakSentence(currentSentenceIdx);
    });

    speechSynthesis.speak(utterance);
  }

  /**
   * Highlight the word currently being spoken within a sentence.
   * Maps the character index in the aggregated sentence text back to
   * the individual text-layer spans.
   */
  function highlightActiveWord(sentence, charIndex, charLength) {
    // Remove active highlights (keep sentence highlight)
    sentence.spans.forEach(span => {
      span.classList.remove('reading-active');
      span.classList.add('reading-sentence');
    });

    // Figure out which span(s) the spoken word falls into
    let offset = 0;
    for (const span of sentence.spans) {
      const spanText = span.textContent;
      const spanStart = offset;
      const spanEnd = offset + spanText.length;

      if (charIndex < spanEnd && charIndex + (charLength || 1) > spanStart) {
        span.classList.add('reading-active');
      }
      offset = spanEnd;
    }
  }

  function pauseSpeaking() {
    speechSynthesis.pause();
    isPaused = true;
    updatePlayButton();
  }

  function resumeSpeaking() {
    speechSynthesis.resume();
    isPaused = false;
    updatePlayButton();
  }

  function stopSpeaking() {
    speechSynthesis.cancel();
    isSpeaking = false;
    isPaused = false;
    currentSentenceIdx = 0;
    currentUtterance = null;
    clearHighlights();
    updatePlayButton();
  }

  function clearHighlights() {
    textSpans.forEach(span => {
      span.classList.remove('reading-sentence', 'reading-active');
    });
  }

  function updatePlayButton() {
    if (isSpeaking && !isPaused) {
      playIcon.style.display = 'none';
      pauseIcon.style.display = '';
    } else {
      playIcon.style.display = '';
      pauseIcon.style.display = 'none';
    }
  }

  // ── Click-to-read: click a sentence to start reading from there ──
  textLayer.addEventListener('click', (e) => {
    if (!pdfDoc || !isSpeaking) return;

    const clickedSpan = e.target;
    if (clickedSpan.tagName !== 'SPAN') return;

    // Find which sentence this span belongs to
    for (let i = 0; i < sentences.length; i++) {
      if (sentences[i].spans.includes(clickedSpan)) {
        speechSynthesis.cancel();
        currentSentenceIdx = i;
        speakSentence(i);
        break;
      }
    }
  });

  // ── Resize handler ────────────────────────────
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (pdfDoc) {
        const wasPlaying = isSpeaking;
        stopSpeaking();
        renderPage(currentPage).then(() => {
          if (wasPlaying) startSpeaking();
        });
      }
    }, 300);
  });

})();
