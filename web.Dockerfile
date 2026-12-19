FROM nginx:1.27-alpine

ARG WEB_BUILD
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY ${WEB_BUILD}/ /usr/share/nginx/html/

EXPOSE 80

