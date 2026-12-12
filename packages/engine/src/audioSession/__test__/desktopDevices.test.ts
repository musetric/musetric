import { type AudioDevice } from '@musetric/audio/recording';
import { describe, expect, it } from 'vitest';
import { matchDesktopDevices } from '../desktopDevices.js';

const pageDevice =
  (kind: AudioDevice['kind']) =>
  (deviceId: string, label: string): AudioDevice => ({
    deviceId,
    groupId: `group-${deviceId}`,
    kind,
    label,
  });
const pageInput = pageDevice('audioinput');
const pageOutput = pageDevice('audiooutput');

describe('matchDesktopDevices', () => {
  it('takes the page input of the name Chromium gives', () => {
    const labels = [
      'Microphone (High Definition Audio)',
      'Headset (Wireless Earbuds) (Bluetooth)',
      'Microphone (USB Microphone) (0d8c:0014)',
    ];
    const inputs = matchDesktopDevices(
      'audioinput',
      labels.map((label, index) => ({
        id: `endpoint-${index}`,
        label: label.replace(/ \((?:Bluetooth|0d8c:0014)\)$/u, ''),
      })),
      [
        pageInput('default', `Default - ${labels[0]}`),
        ...labels.map((label, index) => pageInput(`page-${index}`, label)),
      ],
    );
    expect(inputs).toEqual(
      labels.map((label, index) => ({
        nativeId: `endpoint-${index}`,
        port: { id: `page-${index}`, label, groupId: `group-page-${index}` },
      })),
    );
  });

  it('keeps the native input when the page has no name or two alike', () => {
    const twins = [
      { id: 'endpoint-a', label: 'Microphone (USB Audio)' },
      { id: 'endpoint-b', label: 'Microphone (USB Audio)' },
    ];
    const unnamed = matchDesktopDevices('audioinput', twins.slice(0, 1), [
      pageInput('', ''),
    ]);
    const doubled = matchDesktopDevices('audioinput', twins, [
      pageInput('page-a', 'Microphone (USB Audio)'),
    ]);
    expect([...unnamed, ...doubled]).toEqual(
      [twins[0], ...twins].map((port) => ({ nativeId: port.id, port })),
    );
  });

  it('takes an output only from the outputs of the page', () => {
    const label = 'Speakers (Realtek(R) Audio)';
    const outputs = matchDesktopDevices(
      'audiooutput',
      [{ id: 'endpoint-out', label }],
      [
        pageInput('page-in', label),
        pageOutput('default', `Default - ${label}`),
        pageOutput('page-out', label),
      ],
    );
    expect(outputs).toEqual([
      {
        nativeId: 'endpoint-out',
        port: { id: 'page-out', label, groupId: 'group-page-out' },
      },
    ]);
  });
});
