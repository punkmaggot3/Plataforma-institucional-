import assert from 'node:assert/strict';
import test from 'node:test';
import { computeQuizGrade, computeQuizSpeedScore } from '../src/shared/icfes.ts';
import { isSafeAttachmentDataUrl, isSafeImageDataUrl, verifyPdfMagicBytes } from '../src/shared/media.ts';

test('computeQuizSpeedScore scales linearly from 100 down to 50 for correct answers and returns 0 when incorrect', () => {
  assert.equal(computeQuizSpeedScore(true, 0, 20), 100);
  assert.equal(computeQuizSpeedScore(true, 10_000, 20), 75);
  assert.equal(computeQuizSpeedScore(true, 20_000, 20), 50);
  assert.equal(computeQuizSpeedScore(true, 35_000, 20), 50); // clamped at minimum 50
  assert.equal(computeQuizSpeedScore(false, 0, 20), 0);
  assert.equal(computeQuizSpeedScore(false, 5_000, 20), 0);
});

test('computeQuizGrade keeps academic grade strictly proportional to correct answers over 5.0', () => {
  assert.equal(computeQuizGrade(6, 10, 5.0), 3.0);
  assert.equal(computeQuizGrade(8, 10, 5.0), 4.0);
  assert.equal(computeQuizGrade(10, 10, 5.0), 5.0);
  assert.equal(computeQuizGrade(0, 10, 5.0), 0.0);
});

test('media validators allow safe raster images and real PDFs while blocking SVG/HTML/JS URLs', () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const fakeSvg = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+';
  const jsUrl = 'javascript:alert(1)';

  assert.equal(isSafeImageDataUrl(validPng), true);
  assert.equal(isSafeImageDataUrl(''), true);
  assert.equal(isSafeImageDataUrl(fakeSvg), false);
  assert.equal(isSafeImageDataUrl(jsUrl), false);

  // "%PDF-1.4\n" encoded in base64 = "JVBERi0xLjQK"
  const realPdf = 'data:application/pdf;base64,JVBERi0xLjQK';
  const spoofedPdf = 'data:application/pdf;base64,PEhUTUw+PC9IVE1MPg==';

  assert.equal(verifyPdfMagicBytes(realPdf), true);
  assert.equal(verifyPdfMagicBytes(spoofedPdf), false);
  assert.equal(isSafeAttachmentDataUrl(realPdf), true);
  assert.equal(isSafeAttachmentDataUrl(spoofedPdf), false);
  assert.equal(isSafeAttachmentDataUrl(validPng), true);
  assert.equal(isSafeAttachmentDataUrl(fakeSvg), false);
});
