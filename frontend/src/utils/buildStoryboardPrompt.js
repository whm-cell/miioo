/**
 * @file buildStoryboardPrompt.js
 * @structure-index
 *
 * 将分镜字段组合为生成面板初始提示词的纯函数。
 */

import { showDramaPrompt } from './DramaShotFields.js';

export default function buildStoryboardPrompt(shot, subjects) {
  const format = (value) => (subjects ? showDramaPrompt(value, subjects) : value);
  const lines = [];
  const paramParts = [
    shot?.params?.framing,
    shot?.params?.cameraMotion,
    shot?.params?.angle,
    shot?.params?.composition,
    shot?.params?.duration,
  ].filter(Boolean);
  if (paramParts.length) lines.push(paramParts.join('，'));

  const atmosphereParts = [format(shot?.lightShadow), format(shot?.ambientSound)].filter(Boolean);
  if (atmosphereParts.length) lines.push(atmosphereParts.join('，'));

  if (shot?.description) lines.push(format(shot.description));

  if (shot?.narration?.segments?.length > 0) {
    lines.push(shot.narration.segments.map((segment) => `${format(segment.role)}：${format(segment.lines)}`).join('，'));
  }

  return lines.join('\n');
}
