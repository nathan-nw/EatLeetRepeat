import type { MetadataRoute } from 'next';

// Minimal PWA manifest. Required for iOS Safari push, which only works after the
// app is added to the home screen (iOS 16.4+).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Eat Leet Repeat',
    short_name: 'Eat Leet',
    description: 'See every accepted LeetCode solve, including the problems you come back to.',
    start_url: '/dashboard',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#059669',
    icons: [{ src: '/icon', sizes: '512x512', type: 'image/png', purpose: 'any' }],
  };
}
