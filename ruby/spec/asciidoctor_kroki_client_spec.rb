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
        def get(uri, _, _, _)
          "GET #{uri}"
        end

        def post(uri, data, _, _, _)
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
  it 'should remove trailing slashes from the server URL with a POST request' do
    kroki_http_client = Class.new do
      class << self
        def post(uri, data, _, _, _)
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
    end.new('type', 'format', 'text')
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'https://my-server/kroki//', http_method: 'post', http_client: kroki_http_client)
    expect(kroki_client.server_url).to eq('https://my-server/kroki')
    result = kroki_client.get_image(kroki_diagram, 'utf8')
    expect(result).to eq('POST https://my-server/kroki/type/format - text')
  end
  it 'should get an image with GET request if the URI length is lower or equals than the value configured' do
    kroki_http_client = Class.new do
      class << self
        def get(uri, _, _, _)
          "GET #{uri}"
        end

        def post(uri, data, _, _, _)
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
  context 'with diagram options' do
    let(:kroki_http_client) do
      Class.new do
        class << self
          def post(uri, data, _, _, _)
            "POST #{uri} - #{data}"
          end
        end
      end
    end
    let(:kroki_diagram) { AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob', nil, { 'theme' => 'my theme/value', 'no-separation' => true }) }

    it 'should send the diagram options as URL-encoded query parameters with a POST request' do
      kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'post', http_client: kroki_http_client)
      result = kroki_client.get_image(kroki_diagram, 'utf8')
      expect(result).to eq('POST http://localhost:8000/plantuml/svg?theme=my%20theme%2Fvalue&no-separation=true - alice -> bob')
    end
    it 'should warn when the diagram options make the request URI exceed the max URI length' do
      logger = Asciidoctor::MemoryLogger.new
      client_opts = { server_url: 'http://localhost:8000', http_method: 'post', http_client: kroki_http_client, max_uri_length: 20 }
      kroki_client = AsciidoctorExtensions::KrokiClient.new(client_opts, logger)
      # no warning without options, since the URI can't be shortened
      kroki_client.get_image(AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob'), 'utf8')
      (expect logger.messages).to be_empty
      # the request is sent anyway
      result = kroki_client.get_image(kroki_diagram, 'utf8')
      (expect result).to start_with 'POST http://localhost:8000/plantuml/svg?theme='
      (expect logger.messages.size).to eq 1
      (expect logger.messages[0][:message][:text]).to include('414').and include('diagram options')
    end
    it 'should apply the diagram options with a POST request', kroki_server: true do
      http_client = AsciidoctorExtensions::KrokiHttpClient
      post_client = AsciidoctorExtensions::KrokiClient.new(server_url: kroki_server_url, http_method: 'post', http_client: http_client)
      get_client = AsciidoctorExtensions::KrokiClient.new(server_url: kroki_server_url, http_method: 'get', http_client: http_client)
      themed = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob', nil, { 'theme' => 'bluegray' })
      plain = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob')
      themed_svg = post_client.text_content(themed)
      (expect themed_svg).to eq get_client.text_content(themed)
      (expect themed_svg).not_to eq post_client.text_content(plain)
    end
  end
  it 'should identify a failed GET request without the encoded diagram' do
    kroki_http_client = Class.new do
      class << self
        def get(uri, _, _, _)
          raise "GET #{uri} - server returns 400 status code; response: Error 400: Syntax Error?"
        end
      end
    end
    kroki_diagram = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob')
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'get', http_client: kroki_http_client)
    (expect { kroki_client.get_image(kroki_diagram, 'utf8') }).to raise_error(
      RuntimeError, 'GET http://localhost:8000/plantuml/svg - server returns 400 status code; response: Error 400: Syntax Error?'
    )
  end
  it 'should not change an error that does not contain the request URI' do
    kroki_http_client = Class.new do
      class << self
        def get(_, _, _, _)
          raise Errno::ECONNREFUSED, 'connect(2) for "localhost" port 8000'
        end
      end
    end
    kroki_diagram = AsciidoctorExtensions::KrokiDiagram.new('plantuml', 'svg', 'alice -> bob')
    kroki_client = AsciidoctorExtensions::KrokiClient.new(server_url: 'http://localhost:8000', http_method: 'get', http_client: kroki_http_client)
    (expect { kroki_client.get_image(kroki_diagram, 'utf8') }).to raise_error(Errno::ECONNREFUSED, /port 8000/)
  end
end
