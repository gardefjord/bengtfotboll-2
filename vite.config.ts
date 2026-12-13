import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1]
const isGhPages = process.env.GITHUB_ACTIONS === 'true' && Boolean(repoName)

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: process.env.BENGT_LOCAL_SUPABASE_PROXY === 'true' ? {
    proxy: {
      '^/local-supabase/(auth/v1|rest/v1)(/|$)': {
        target: 'http://127.0.0.1:54321',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/local-supabase/, ''),
      },
    },
  } : undefined,
  base: isGhPages ? `/${repoName}/` : '/',
})
