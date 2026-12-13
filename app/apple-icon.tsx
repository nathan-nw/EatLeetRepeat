import { ImageResponse } from 'next/og';

// Home-screen icon for iOS (needed for installed-PWA push).
export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

export default function AppleIcon() {
  return new ImageResponse(
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: '#059669', color: 'white', fontSize: 70, fontWeight: 700, letterSpacing: -3 }}>
      ELR
    </div>,
    size,
  );
}
