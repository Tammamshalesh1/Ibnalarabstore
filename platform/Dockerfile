FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-17-jre-headless ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY platform/package*.json ./platform/
RUN cd /app/platform && npm ci
COPY platform ./platform
COPY shared ./shared
WORKDIR /app/platform
RUN npx --yes firebase-tools@latest emulators:exec --only firestore --project demo-ibnalarabstore-rules "node --test tests/order-rules.test.js"
RUN npm run build
EXPOSE 10000
CMD ["node", "-e", "require('http').createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('IbnAlArabStore wallet transfer test runner is ready')}).listen(process.env.PORT||10000,'0.0.0.0')"]
