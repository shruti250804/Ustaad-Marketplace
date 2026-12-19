FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY web_builds/customer/ /usr/share/nginx/html/
COPY web_builds/customer/admin.html /usr/share/nginx/html/index.html
EXPOSE 80
