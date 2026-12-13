// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shared input-device selection for the camera and the microphone.
// THE PREFERRED DEVICE is the C920 webcam — the camera doing the
// tracking, and the microphone physically pointed at the player: with
// no explicit device asked for, each opener takes the first input of
// its kind whose label matches, and the system default when none does
// (or when labels are still locked behind a never-granted permission).
// The HUD's pickers always override the preference with an exact
// device.
export const PREFERRED_INPUT_PATTERN = /C920/i;

export interface MediaInput {
  id: string;
  label: string;
}

// The devices of one kind, for the HUD's pickers: blank labels (not
// yet unlocked by a granted permission) filled with a numbered
// placeholder.
export async function listInputs(
  media: MediaDevices | null,
  kind: 'audioinput' | 'videoinput',
): Promise<MediaInput[]> {
  if (!media) return [];
  const devices = await media.enumerateDevices();
  const fallback = kind === 'videoinput' ? 'Camera' : 'Microphone';
  return devices.filter(device => device.kind === kind)
    .map((device, index) => ({
      id: device.deviceId,
      label: device.label || `${fallback} ${index + 1}`,
    }));
}

// The first input of the kind whose label matches the preferred
// pattern; null when none does, labels are locked, or enumeration
// itself fails — the system default serves then.
export async function findPreferredInput(
  media: MediaDevices | null,
  kind: 'audioinput' | 'videoinput',
): Promise<string | null> {
  try {
    const inputs = await listInputs(media, kind);
    return inputs.find(
      input => PREFERRED_INPUT_PATTERN.test(input.label))?.id ?? null;
  } catch {
    return null;
  }
}
