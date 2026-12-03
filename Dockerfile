# BUILD
FROM ubuntu:26.04@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db as builder

WORKDIR /opt/src

RUN apt-get update && apt-get install -y \
        curl \
        ca-certificates \
    && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y \
        nodejs \
        build-essential \
        libvips-dev \
        libheif-dev \
        libfftw3-dev \
        libsqlite3-dev \
        gcc \
        g++ \
        make \
        python3 \
        wget \
    && rm -rf /var/lib/apt/lists/*

COPY cloudphotomanager-server cloudphotomanager-server

RUN cd cloudphotomanager-server && \
    npm ci && \
    npm run build && \
    npm prune --omit=dev

COPY cloudphotomanager-web cloudphotomanager-web

RUN cd cloudphotomanager-web && \
    npm ci && \
    npm run generate

# RUN
FROM ubuntu:26.04@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db

RUN apt-get update && apt-get install -y \
        curl \
        ca-certificates \
    && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y \
        nodejs \
        build-essential \
        darktable \
        dcraw \
        ffmpeg \
        g++ \
        gcc \
        imagemagick \
        libavif-dev \
        libexpat1-dev \
        libfftw3-dev \
        libgif-dev \
        libheif-dev \
        libheif-examples \
        libheif-plugin-libde265 \
        libjpeg-dev \
        libpng-dev \
        libraw-bin \
        libraw-dev \
        libtiff-dev \
        libwebp-dev \
        libxml2-dev \
        make \
        nginx \
        pkg-config \
        python3 \
        swig \
        wget \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pm2

COPY docker-config/connection-upgrade.conf /etc/nginx/conf.d/connection-upgrade.conf
COPY docker-config/default.conf /etc/nginx/sites-enabled/default
COPY docker-config/ecosystem.config.js /opt/app/cloudphotomanager/ecosystem.config.js

COPY cloudphotomanager-tools /opt/app/cloudphotomanager/tools
COPY --from=builder /opt/src/cloudphotomanager-server/node_modules /opt/app/cloudphotomanager/node_modules
COPY --from=builder /opt/src/cloudphotomanager-server/dist /opt/app/cloudphotomanager/dist
COPY --from=builder /opt/src/cloudphotomanager-web/.output/public /opt/app/cloudphotomanager/web
COPY config.json /etc/cloudphotomanager/config.json
COPY cloudphotomanager-server/sql /opt/app/cloudphotomanager/sql
COPY package.json /opt/app/cloudphotomanager/package.json

WORKDIR /opt/app/cloudphotomanager

EXPOSE 80

CMD ["pm2-runtime", "ecosystem.config.js"]
