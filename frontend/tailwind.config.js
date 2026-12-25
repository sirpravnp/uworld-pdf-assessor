/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        uworld: {
          navy: "#1b365d",
          navyDark: "#122645",
          blue: "#2b5797",
          accent: "#3b82f6",
          sidebar: "#e8edf4",
          highlight: "#fef08a"
        }
      }
    }
  },
  plugins: []
}
