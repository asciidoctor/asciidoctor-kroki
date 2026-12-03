# frozen_string_literal: true

require 'rspec_helper'
require 'asciidoctor'
require_relative '../lib/asciidoctor/extensions/asciidoctor_kroki'

describe AsciidoctorExtensions::KrokiClient do
  it 'should use adaptive method when http method is invalid' do
    kroki_http_client = AsciidoctorExtensions::KrokiHttpClient
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'patch', http_client: kroki_http_client)
    expect(kroki_client.method).to eq('adaptive')
  end
  it 'should use post method when http method is post' do
    kroki_http_client = AsciidoctorExtensions::KrokiHttpClient
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'POST', http_client: kroki_http_client)
    expect(kroki_client.method).to eq('post')
  end
  it 'should use get method when http method is get' do
    kroki_http_client = AsciidoctorExtensions::KrokiHttpClient
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'get', http_client: kroki_http_client)
    expect(kroki_client.method).to eq('get')
  end
  it 'should use 4000 as the default max URI length' do
    kroki_http_client = AsciidoctorExtensions::KrokiHttpClient
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'get', http_client: kroki_http_client)
    expect(kroki_client.max_uri_length).to eq(4000)
  end
  it 'should use a custom value as max URI length' do
    kroki_http_client = AsciidoctorExtensions::KrokiHttpClient
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'get', http_client: kroki_http_client, max_uri_length: 8000)
    expect(kroki_client.max_uri_length).to eq(8000)
  end
  it 'should get an image with POST request if the URI length is greater than the value configured' do
    kroki_http_client = Class.new do
      class << self
        def get(uri, _)
          "GET #{uri}"
        end

        def post(uri, data, _, _)
          "POST #{uri} - #{data}"
        end
      end
    end
    kroki_diagram = Class.new do
      attr_reader :type, :text, :format, :opts

      def initialize(type, format, text, opts = {})
        @text = text
        @type = type
        @format = format
        @opts = opts
      end

      def get_diagram_uri(_)
        'diagram-uri'
      end
    end.new('type', 'format', 'text')
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'adaptive', http_client: kroki_http_client, max_uri_length: 10)
    result = kroki_client.get_image(kroki_diagram, 'utf8')
    expect(result).to eq('POST http://localhost:8000/type/format - text')
  end
  context 'with diagram options' do
    it 'should send the diagram options as URL-encoded query parameters with a POST request' do
      kroki_http_client = Class.new do
        class << self
          def post(uri, data, _, _)
            "POST #{uri} - #{data}"
          end
        end
      end
      kroki_diagram = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob', nil, { 'theme' => 'my theme/value', 'no-separation' => true })
      kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'post', http_client: kroki_http_client)
      result = kroki_client.get_image(kroki_diagram, 'utf8')
      expect(result).to eq('POST http://localhost:8000/plantuml/svg?theme=my%20theme%2Fvalue&no-separation=true - alice -> bob')
    end
    it 'should not send the diagram options as request headers' do
      server = TCPServer.new('127.0.0.1', 0)
      headers = []
      thread = Thread.new do
        client = server.accept
        while (line = client.gets) && line != "\r\n"
          headers << line.chomp.downcase
        end
        # the body must be read before the connection is closed, otherwise the client gets a connection reset on Windows
        client.read(headers.grep(/^content-length:/).first.to_s.split(':').last.to_i)
        client.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
        client.close
      end
      url = "http://127.0.0.1:#{server.addr[1]}/plantuml/svg?theme=bluegray"
      result = AsciidoctorExtensions::KrokiHttpClient.post(url, 'alice -> bob', { 'theme' => 'bluegray' }, 'utf8')
      thread.join(5)
      server.close
      expect(result).to eq('ok')
      expect(headers.grep(/^kroki-diagram-options-/)).to be_empty
      expect(headers).to include('content-type: text/plain')
    end
    it 'should apply the diagram options with a POST request', kroki_server: true do
      http_client = AsciidoctorExtensions::KrokiHttpClient
      post_client = AsciidoctorExtensions::KrokiClient.new(server_url: kroki_server_url, http_method: 'post', http_client: http_client)
      get_client = AsciidoctorExtensions::KrokiClient.new(server_url: kroki_server_url, http_method: 'get', http_client: http_client)
      themed = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob', nil, { 'theme' => 'bluegray' })
      plain = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob')
      themed_svg = post_client.text_content(themed)
      expect(themed_svg).to eq(get_client.text_content(themed))
      expect(themed_svg).not_to eq(post_client.text_content(plain))
    end
  end
  it 'should get an image with GET request if the URI length is lower or equals than the value configured' do
    kroki_http_client = Class.new do
      class << self
        def get(uri, _, _)
          "GET #{uri}"
        end

        def post(uri, data, _, _)
          "POST #{uri} - #{data}"
        end
      end
    end
    kroki_diagram = Class.new do
      attr_reader :type, :text, :format, :opts

      def initialize(type, format, text, opts = {})
        @text = text
        @type = type
        @format = format
        @opts = opts
      end

      def get_diagram_uri(_)
        'diagram-uri'
      end
    end.new('type', 'format', 'text')
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'adaptive', http_client: kroki_http_client, max_uri_length: 11)
    result = kroki_client.get_image(kroki_diagram, 'utf8')
    expect(result).to eq('GET diagram-uri')
  end
end
