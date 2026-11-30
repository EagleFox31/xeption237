import React from 'react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import StaffLocaleToggle from '../components/admin/staffApp/StaffLocaleToggle';
import { resetStaffLocaleStoreForTests } from '../hooks/useStaffLocale';
import { STAFF_LOCALE_KEY } from '../utils/staffI18n';
import { TutorialStep } from '../components/admin/staffApp/StaffEnrollmentSteps';
import { TUTORIAL_SLIDES } from '../utils/staffEnrollment';

const forceLocale = (locale: 'fr' | 'en') => {
  localStorage.setItem(STAFF_LOCALE_KEY, locale);
  resetStaffLocaleStoreForTests();
};

beforeEach(() => forceLocale('fr'));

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

describe('TutorialStep — version anglaise', () => {
  it('Given un téléphone réglé en anglais, Then la vidéo et les boutons sont en anglais', () => {
    forceLocale('en');
    const { video } = setup();
    expect(video.getAttribute('src')).toMatch(/media\/staff-onboarding-en\.mp4$/);
    expect(screen.getByRole('button', { name: 'Play the video' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy();
  });

  it('Given l’employé appuie sur EN, Then l’écran bascule et le choix est mémorisé', () => {
    render(<><StaffLocaleToggle /><TutorialStep index={0} onNext={vi.fn()} onPrev={vi.fn()} onSkip={vi.fn()} /></>);
    expect(screen.getByRole('button', { name: 'fr' }).getAttribute('aria-pressed')).toBe('true');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'en' })));
    expect(screen.getByRole('button', { name: 'Play the video' })).toBeTruthy();
    expect(localStorage.getItem(STAFF_LOCALE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });
});
