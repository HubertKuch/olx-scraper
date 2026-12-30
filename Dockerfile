FROM node:26-alpine
ENV NODE_ENV=production TZ=Europe/Warsaw
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY *.ts web.html ./
RUN mkdir data && chown node:node data
USER node
VOLUME /app/data
CMD ["node", "index.ts"]
