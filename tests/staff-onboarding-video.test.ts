import { describe, expect, it } from 'vitest';
import {
  STAFF_ONBOARDING_VIDEO_PATH,
  onboardingVideoReducer,
  publicAssetUrl,
  type OnboardingVideoEvent,
  type OnboardingVideoMode,
} from '../utils/staffOnboardingVideo';

const run = (events: OnboardingVideoEvent[], from: OnboardingVideoMode = 'ready') =>
  events.reduce(onboardingVideoReducer, from);

describe('onboardingVideoReducer', () => {
  it('Given la vidéo prête, When l’employé appuie sur lecture, Then elle joue', () => {
    expect(run([{ type: 'PLAY' }])).toBe('playing');
  });

  it('met en pause puis reprend', () => {
    expect(run([{ type: 'PLAY' }, { type: 'PAUSE' }])).toBe('paused');
    expect(run([{ type: 'PLAY' }, { type: 'PAUSE' }, { type: 'PLAY' }])).toBe('playing');
  });

  it('ignore une pause avant la lecture', () => {
    expect(run([{ type: 'PAUSE' }])).toBe('ready');
  });

  it('Given une vidéo illisible, Then on retombe sur les écrans texte et on y reste', () => {
    expect(run([{ type: 'PLAY' }, { type: 'FAILED' }])).toBe('slides');
    expect(run([{ type: 'FAILED' }, { type: 'PLAY' }])).toBe('slides');
  });

  it('permet de choisir la version texte', () => {
    expect(run([{ type: 'SHOW_SLIDES' }])).toBe('slides');
  });
});

describe('publicAssetUrl', () => {
  it('préfixe avec la base Vite sans double slash', () => {
    expect(publicAssetUrl(STAFF_ONBOARDING_VIDEO_PATH)).toBe('/media/staff-onboarding.mp4');
    expect(publicAssetUrl('/media/a.mp4', './')).toBe('./media/a.mp4');
    expect(publicAssetUrl('media/a.mp4', '/app')).toBe('/app/media/a.mp4');
  });
});
