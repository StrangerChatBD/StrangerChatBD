FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /app
COPY --chown=pwuser:pwuser package*.json ./
RUN npm install --omit=dev
COPY --chown=pwuser:pwuser . .
USER pwuser
CMD ["node", "server.js"]
