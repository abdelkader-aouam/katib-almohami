FROM node:24-alpine
WORKDIR /app
COPY . .
RUN mkdir -p /app/data && chmod -R 777 /app
ENV NODE_ENV=production PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]







