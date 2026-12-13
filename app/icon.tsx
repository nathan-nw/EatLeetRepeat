import { ImageResponse } from 'next/og';

// App icon for the PWA manifest and push notifications.
export const size = { width: 512, height: 512 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: '#059669', color: 'white', fontSize: 200, fontWeight: 700, letterSpacing: -8 }}>
      ELR
    </div>,
    size,
  );
}
