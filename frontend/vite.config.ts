import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: {
      '/chart': 'http://127.0.0.1:19831',
    },
  },
})
