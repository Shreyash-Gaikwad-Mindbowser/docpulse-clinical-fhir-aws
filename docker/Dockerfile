FROM public.ecr.aws/docker/library/node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY worker.mjs ./
USER node
CMD ["node", "worker.mjs"]
