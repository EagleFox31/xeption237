import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TutorialStep } from '../components/admin/staffApp/StaffEnrollmentSteps';
import { TUTORIAL_SLIDES } from '../utils/staffEnrollment';

const setup = () => {
  const props = { index: 0, onNext: vi.fn(), onPrev: vi.fn(), onSkip: vi.fn() };
  const view = render(<TutorialStep {...props} />);
  const video = view.container.querySelector('video') as HTMLVideoElement;
  return { props, video };
};

describe('TutorialStep — vidéo d’onboarding', () => {
  it('affiche la vidéo avec un bouton de lancement, Passer et la version texte', () => {
    const { video } = setup();
    expect(video.getAttribute('src')).toMatch(/media\/staff-onboarding\.mp4$/);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(screen.getByRole('button', { name: 'Lancer la vidéo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Passer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lire en texte' })).toBeTruthy();
  });

  it('Given la vidéo terminée, Then on passe à l’accueil Telegram', () => {
    const { video, props } = setup();
    fireEvent.ended(video);
    expect(props.onSkip).toHaveBeenCalledTimes(1);
  });

  it('Given une vidéo illisible, Then les écrans texte s’affichent', () => {
    const { video } = setup();
    fireEvent.error(video);
    expect(screen.getByText(TUTORIAL_SLIDES[0].title)).toBeTruthy();
  });

  it('bascule le son', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Couper le son' }));
    expect(screen.getByRole('button', { name: 'Activer le son' })).toBeTruthy();
  });

  it('pendant la lecture, le bouton principal devient « Continuer »', () => {
    const { video } = setup();
    fireEvent.play(video);
    expect(screen.queryByRole('button', { name: 'Lancer la vidéo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeTruthy();
  });
});
